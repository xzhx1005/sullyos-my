import {FRIEND_FEED_OUTPUT_TOKENS, FRIEND_REPLY_OUTPUT_TOKENS, withFriendFeedOutputBudget} from './friendFeedLimits';
import {readDedicatedFriendFeedResponse} from './friendFeedOutput';
import type {APIConfig, RealtimeConfig, UserProfile} from '../types';
import {DB} from './db';
import {createLocalId} from './localId.js';
import {mutateFriendFeed, readFriendFeed, friendPostsForCharacter, type FriendPost} from './friendFeed';
import {friendCommentPool, weightedFriendPick} from './friendFeedCommunity';
export {weightedFriendPick} from './friendFeedCommunity';
import {resolveFriendFeedSettings, type FriendRefreshKind} from './friendFeedSettings';
import {prepareFriendFeedEmotionTask, landFriendFeedEmotionAction, releaseFriendFeedEmotionTask} from './friendFeedEmotion';
import {buildFriendFeedReplyPayload} from './friendFeedReplies';
import {resolveFriendFeedApi} from './friendFeedApi';
import {safeFetchJson} from './safeApi';
import {generateChatImage, imageValueToBlob, persistGeneratedImage, pickCharacterReferenceImages, resolveImageGenEndpoint} from './chatImageGen';
import {friendFeedMentionsUser, type FriendImageCard} from './friendFeedImages';

/** 一轮刷新最多真正画几张：生图比对话贵得多，超出的新帖保留文字配图，不为配图无限扣费。 */
const MAX_GENERATED_FRIEND_IMAGES = 3;

/**
 * 角色写的 imageCards 本来是「只有文字、没有真实像素」的配图。生图 API 配好后，
 * 把这次刷新新落库的帖子逐张画出来，存成与手动上传一致的 blobref 配图。
 * 每条新帖至少画一张：模型漏写 imageCards 时用正文当画面描述兜底。
 * 帖子写到用户名字/网名，或本轮是「与你有关」的路人时，再把用户档案里的参考图一起带上。
 * 没配生图、画失败或存失败都原样保留文字配图，绝不影响已经发出的动态。
 */
async function illustrateNewFriendPosts(beforeIds: Set<string>, globalApi: APIConfig,
    characters: Awaited<ReturnType<typeof DB.getAllCharacters>>, onStatus: (status: string) => void,
    user: UserProfile, userNames: readonly string[], relatedRound: boolean): Promise<string[]> {
    const config = globalApi.imageGenApi;
    if (!resolveImageGenEndpoint(config) || !config) return [];
    const drafts = (await readFriendFeed()).posts.filter(post => !beforeIds.has(post.id) && !post.synced && !post.images?.length);
    if (!drafts.length) return [];
    const fallbackScene = (post: FriendPost): string => {
        const text = (post.text || '').trim();
        return text ? `为这条动态配一张生活化的画面，不添加文字。动态内容：${text}`.slice(0, 600) : '';
    };
    type IllustrationWork = {
        post: FriendPost; hadCards: boolean; cards: FriendImageCard[]; next: number;
        generated: {url: string; thumbnail: string}[]; remaining: FriendImageCard[];
    };
    const work: IllustrationWork[] = drafts.map(post => {
        const hadCards = !!post.imageCards?.length;
        const cards: FriendImageCard[] = hadCards ? [...(post.imageCards || [])] : [{caption: '', description: fallbackScene(post)}];
        return {post, hadCards, cards: cards.filter(card => card.description.trim()), next: 0, generated: [], remaining: []};
    }).filter(item => item.cards.length);
    if (!work.length) return [];
    const warnings: string[] = [];
    let budget = MAX_GENERATED_FRIEND_IMAGES;
    let userRefBlob: Blob | null | undefined;
    const loadUserRef = async () => {
        if (userRefBlob === undefined) {
            try { userRefBlob = user.imageGenReference ? await imageValueToBlob(user.imageGenReference) : null; }
            catch { userRefBlob = null; }
        }
        return userRefBlob;
    };
    onStatus('正在为动态生成配图…');
    const draw = async (item: IllustrationWork, card: FriendImageCard) => {
        budget--;
        const author = characters.find(character => character.id === item.post.authorId);
        const referenceValue = pickCharacterReferenceImages(author)[0];
        const reference = referenceValue ? await imageValueToBlob(referenceValue) : null;
        const userReference = relatedRound || friendFeedMentionsUser(item.post, userNames) ? await loadUserRef() : null;
        try {
            const blob = await generateChatImage({config, prompt: card.description, stylePrompt: config.prompt, reference, ...(userReference ? {userReference} : {})});
            const token = await persistGeneratedImage(blob);
            item.generated.push({url: token, thumbnail: token});
        } catch {
            item.remaining.push(card);
        }
    };
    // 第一轮每条新帖先画一张，避免一条多图帖把额度吃光；第二轮再补多出来的图。
    for (const item of work) {
        if (budget <= 0) break;
        await draw(item, item.cards[item.next++]);
    }
    for (const item of work) {
        while (item.next < item.cards.length) {
            if (budget <= 0) { item.remaining.push(...item.cards.slice(item.next)); item.next = item.cards.length; break; }
            await draw(item, item.cards[item.next++]);
        }
    }
    for (const item of work) {
        if (!item.generated.length) continue;
        await mutateFriendFeed(feed => {
            const post = feed.posts.find(entry => entry.id === item.post.id);
            if (!post) return;
            post.images = [...(post.images || []), ...item.generated];
            if (item.hadCards) {
                if (item.remaining.length) post.imageCards = item.remaining; else delete post.imageCards;
            }
        });
        if (item.hadCards && item.remaining.length) warnings.push('部分配图没画成，已保留对应文字描述');
    }
    return warnings;
}


/** Manual refresh: one character request, followed by optional illustration of the new local posts. */
export async function refreshFriendFeed(user: UserProfile, globalApi: APIConfig, realtimeConfig?: RealtimeConfig,
    onStatus: (status: string) => void = () => {}, random = Math.random, commentPostId?: string) {
    const source=commentPostId?'comments':'refresh';
    const lease = createLocalId(), warnings: string[] = [];
    await mutateFriendFeed(feed => {
        if (feed.refreshLease && feed.refreshLease.until > Date.now()) throw Error('朋友们正在赶来，请等这次刷新完成');
        feed.refreshLease = {id: lease, until: Date.now() + 10 * 60 * 1000};
    });
    let task: Awaited<ReturnType<typeof prepareFriendFeedEmotionTask>>, charId = '';
    try {
        onStatus(commentPostId?'朋友们正在翻看评论…':'朋友们正在赶来发动态…');
        const current = await readFriendFeed(), settings = resolveFriendFeedSettings(current.settings);
        const characters = await DB.getAllCharacters();
        const post=commentPostId?current.posts.find(p=>p.id===commentPostId):undefined;
        if(commentPostId&&!post)throw Error('这条动态已经不存在');
        const pool=post?friendCommentPool(characters.filter(c=>friendPostsForCharacter(current,c.id).some(p=>p.id===post.id)),post,settings,current):characters;
        let char = weightedFriendPick(pool.map(c => ({value: c, weight: settings.characterWeights[c.id] ?? 10})), random);
        const kind = weightedFriendPick((['self', 'related', 'stranger'] as FriendRefreshKind[]).map(value => ({value,
            weight: value !== 'self' && (!settings.npcEnabled||char?.phoneState?.allowFictionalContacts===false) ? 0 : settings.contentWeights[value]})), random);
        if (!char || !kind) return {warnings, message: post?.source&&!settings.realContentEnabled?'尚未允许角色阅读真实内容，可在设置中开启':'没有可抽取的角色或内容类型，请在设置中调整权重'};
        // A self round must not pay for a reply that landing will reject as a monologue.
        // NPC rounds still use the original host; zero weights remain excluded.
        if (post && kind === 'self' && post.comments.at(-1)?.authorId === char.id) {
            const eligibleSettings = {...settings,characterWeights:{...settings.characterWeights,[char.id]:0}};
            const alternatives = friendCommentPool(characters.filter(c =>
                friendPostsForCharacter(current,c.id).some(p => p.id === post.id)),post,eligibleSettings,current);
            char = weightedFriendPick(alternatives.map(c => ({value:c,weight:settings.characterWeights[c.id]??10})),random);
            if (!char) return {warnings,message:'最后一条评论已经是这位角色发的，这次未调用 API。你可以先接一句，或在设置中让其他角色参与评论。'};
        }
        charId = char.id;
        const api = await resolveFriendFeedApi(globalApi, char);
        if (!api?.baseUrl || !api.model) throw Error('请在哔哔的 API 设置中配置独立 API，或检查角色 / 全局 API；已有内容已保留');
        task = await prepareFriendFeedEmotionTask(charId, random, undefined, source, kind, commentPostId);
        if (!task) return {warnings, message: '已刷新，这位朋友刚刚参与过，稍后再试'};
        const maxTokens = commentPostId ? FRIEND_REPLY_OUTPUT_TOKENS : FRIEND_FEED_OUTPUT_TOKENS;
        const prompt = withFriendFeedOutputBudget(task.prompt, maxTokens);
        const messages = (await buildFriendFeedReplyPayload(char, user, globalApi, prompt, realtimeConfig, task)).fullMessages;
        const data = await safeFetchJson(`${api.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
            method: 'POST', headers: {'Content-Type': 'application/json', Authorization: `Bearer ${api.apiKey || 'sk-none'}`},
            body: JSON.stringify({model: api.model, messages, temperature: api.temperature ?? .85, max_tokens: maxTokens, stream: api.stream ?? false,
                ...(api.stream ? {stream_options: {include_usage: true}} : {})}),
        }, 0, 0, {appName: '哔哔', charId, charName: char.name, purpose: commentPostId?'刷新评论':'刷新动态'});
        const result = readDedicatedFriendFeedResponse(data);
        if (result === undefined) throw Error('动态生成格式不完整，请重试');
        const action = result === null ? {requestId: task.id, kind: 'none'} : result;
        if (!action || typeof action !== 'object' || (action as {requestId?: string}).requestId !== task.id)
            throw Error('动态生成任务不匹配，请重试');
        let rejection='模型返回的动作不符合本轮要求，内容未保存', landing={selfKind:'none',npcCount:0,skipped:0};
        if (!await landFriendFeedEmotionAction(charId, action, source,reason=>{rejection=reason;},result=>{landing=result;})) throw Error('内容未发布：'+rejection);
        if (!commentPostId) {
            try {
                const userNames = [user.name, settings.userNickname || ''].filter(Boolean);
                warnings.push(...await illustrateNewFriendPosts(new Set(current.posts.map(post => post.id)), globalApi, characters, onStatus, user, userNames, kind === 'related'));
            }
            catch { warnings.push('配图生成未完成，已发布的动态和文字描述不受影响'); }
        }
        const skipped=landing.skipped?`（${landing.skipped} 条不符合本轮要求，已略过）`:'';
        return {warnings, message: (landing.selfKind === 'none' && !landing.npcCount ? '刷新完成，这次朋友们没有新回应' : commentPostId?'新评论已送达':'新动态已送达')+skipped};
    } finally {
        try {if (task) await releaseFriendFeedEmotionTask(charId, task.id);}
        finally {await mutateFriendFeed(feed => {if (feed.refreshLease?.id === lease) delete feed.refreshLease;});}
    }
}
