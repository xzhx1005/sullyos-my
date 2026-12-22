import {beforeEach, expect, it, vi} from 'vitest';
import {DB} from './db';
import {commentOnFriendPost, ensurePublicFriendFeed, friendPostsForCharacter, mutateFriendFeed, publishFriendPost, readFriendFeed, saveFriendCircle, saveFriendFeedSettings, updateFriendRelation} from './friendFeed';
import {defaultFriendFeedSettings, resolveFriendFeedSettings} from './friendFeedSettings';
import {prepareFriendFeedEmotionTask, landFriendFeedEmotionAction} from './friendFeedEmotion';
import {refreshFriendFeed, weightedFriendPick} from './friendFeedRefresh';
import {runImmediateFriendReplies} from './friendFeedReplies';
import {friendAccountRef, knowsFriendAccount} from './friendFeedGraph';
import {safeFetchJson} from './safeApi';
import {generateChatImage, imageValueToBlob, persistGeneratedImage} from './chatImageGen';
import {friendFeedMentionsUser} from './friendFeedImages';
import type {CharacterProfile, APIConfig, UserProfile} from '../types';
import {friendCommentPool} from './friendFeedCommunity';
import {saveFriendFeedApi, resolveFriendFeedApi} from './friendFeedApi';

vi.mock('./safeApi', async original => ({...await original<typeof import('./safeApi')>(), safeFetchJson: vi.fn()}));
vi.mock('./chatImageGen', async original => ({...await original<typeof import('./chatImageGen')>(), generateChatImage: vi.fn(), persistGeneratedImage: vi.fn(), imageValueToBlob: vi.fn()}));
const a = {id: 'public-a', name: '阿白', systemPrompt: '只有阿白的设定', memories: [], mountedWorldbooks: [],
    contextRangePolicyVersion: 1, contextRangeMode: 'manual', contextLimit: 20} as unknown as CharacterProfile;
const b = {...a, id: 'public-b', name: '阿绿', systemPrompt: '只有阿绿的设定'};
const user = {name: '小雨'} as UserProfile;
const api = {baseUrl: 'https://example.invalid/v1', model: 'test', apiKey: ''} as APIConfig;
const imageApi = {...api, imageGenApi: {enabled: true, baseUrl: 'https://images.example.invalid/v1', apiKey: 'image-secret', model: 'image-test', prompt: '柔和胶片质感'}} as APIConfig;
beforeEach(async () => {
    vi.mocked(safeFetchJson).mockReset();
    vi.mocked(generateChatImage).mockReset();
    vi.mocked(persistGeneratedImage).mockReset();
    vi.mocked(imageValueToBlob).mockReset();
    await DB.deleteDB(); localStorage.clear();
    await DB.saveCharacter(a); await DB.saveCharacter(b); await DB.saveUserProfile(user);
});
async function publicSettings(patch: Partial<ReturnType<typeof defaultFriendFeedSettings>> = {}) {
    await ensurePublicFriendFeed();
    await saveFriendFeedSettings({...defaultFriendFeedSettings(), characterWeights: {[a.id]: 10, [b.id]: 0},
        contentWeights: {self: 100, related: 0, stranger: 0}, ...patch});
}
function reply(action: object) {return {choices: [{message: {content: JSON.stringify({friendFeedAction: action})}}]};}
function response(action: object) {
    vi.mocked(safeFetchJson).mockImplementation(async (_url, init) => {
        const body = JSON.parse(init!.body as string), text = JSON.stringify(body.messages);
        const id = /\\"requestId\\":\\"([^"\\]+)\\"/.exec(text)![1];
        return reply({requestId: id, ...action});
    });
}
it('keeps local image descriptions without calling an unconfigured image API', async () => {
    await publicSettings();
    const card = {caption: '窗影', description: '阳光穿过白色窗帘，落在桌面上'};
    response({kind: 'post', text: '今天的光很好', imageCards: [card]});
    const result = await refreshFriendFeed(user, api, undefined, undefined, () => 0);
    expect(result.message).toBe('新动态已送达');
    expect((await readFriendFeed()).posts[0].imageCards).toEqual([card]);
    expect(generateChatImage).not.toHaveBeenCalled();
});
it('turns a new local image description into a persisted post image', async () => {
    await publicSettings();
    const card = {caption: '窗影', description: '阳光穿过白色窗帘，落在桌面上'};
    const blob = new Blob(['image'], {type: 'image/png'});
    vi.mocked(generateChatImage).mockResolvedValue(blob);
    vi.mocked(persistGeneratedImage).mockResolvedValue('blobref:feed-image');
    response({kind: 'post', text: '今天的光很好', imageCards: [card]});
    const statuses: string[] = [];
    const result = await refreshFriendFeed(user, imageApi, undefined, status => {statuses.push(status);}, () => 0);
    expect(generateChatImage).toHaveBeenCalledWith({config: imageApi.imageGenApi, prompt: card.description, stylePrompt: '柔和胶片质感', reference: null});
    expect(persistGeneratedImage).toHaveBeenCalledWith(blob);
    const post = (await readFriendFeed()).posts[0];
    expect(post.images).toEqual([{url: 'blobref:feed-image', thumbnail: 'blobref:feed-image'}]);
    expect(post.imageCards).toBeUndefined();
    expect(statuses).toContain('正在为动态生成配图…');
    expect(result).toEqual({message: '新动态已送达', warnings: []});
});
it('keeps the published post and its image description when illustration fails', async () => {
    await publicSettings();
    const card = {caption: '窗影', description: '阳光穿过白色窗帘，落在桌面上'};
    vi.mocked(generateChatImage).mockRejectedValue(new Error('image failed'));
    response({kind: 'post', text: '今天的光很好', imageCards: [card]});
    const result = await refreshFriendFeed(user, imageApi, undefined, undefined, () => 0);
    const post = (await readFriendFeed()).posts[0];
    expect(result.message).toBe('新动态已送达');
    expect(post.text).toBe('今天的光很好');
    expect(post.images).toBeUndefined();
    expect(post.imageCards).toEqual([card]);
});
it('limits illustration to three requests per refresh and gives each new post one first', async () => {
    await publicSettings({contentWeights: defaultFriendFeedSettings().contentWeights});
    const ownCards = ['一', '二', '三'].map(caption => ({caption, description: `本人配图${caption}`}));
    const npcCard = {caption: '四', description: '路人配图四'};
    vi.mocked(generateChatImage).mockResolvedValue(new Blob(['image'], {type: 'image/png'}));
    vi.mocked(persistGeneratedImage).mockImplementation(async () => `blobref:feed-${vi.mocked(persistGeneratedImage).mock.calls.length}`);
    response({kind: 'post', text: '本人新动态', imageCards: ownCards,
        npcActions: [{kind: 'post', name: '新路人', text: '路人新动态', imageCards: [npcCard]}]});
    const result = await refreshFriendFeed(user, imageApi, undefined, undefined, () => 0);
    expect(generateChatImage).toHaveBeenCalledTimes(3);
    const feed = await readFriendFeed();
    const ownPost = feed.posts.find(post => post.authorId === a.id)!;
    const npcPost = feed.posts.find(post => post.authorKind === 'npc')!;
    expect(ownPost.images).toHaveLength(2);
    expect(ownPost.imageCards).toEqual([ownCards[2]]);
    expect(npcPost.images).toHaveLength(1);
    expect(npcPost.imageCards).toBeUndefined();
    expect(result.message).toBe('新动态已送达');
});
it('illustrates every new post even when the model omits imageCards', async () => {
    await publicSettings();
    vi.mocked(generateChatImage).mockResolvedValue(new Blob(['image'], {type: 'image/png'}));
    vi.mocked(persistGeneratedImage).mockResolvedValue('blobref:forced-image');
    response({kind: 'post', text: '今天的风很舒服'});
    const result = await refreshFriendFeed(user, imageApi, undefined, undefined, () => 0);
    expect(result.message).toBe('新动态已送达');
    expect(generateChatImage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(generateChatImage).mock.calls[0][0].prompt).toContain('今天的风很舒服');
    const post = (await readFriendFeed()).posts[0];
    expect(post.images).toEqual([{url: 'blobref:forced-image', thumbnail: 'blobref:forced-image'}]);
    expect(post.imageCards).toBeUndefined();
});
it('adds the user reference image when a new post is about the user', async () => {
    await publicSettings({contentWeights: {self: 0, related: 100, stranger: 0}});
    const relatedUser = {...user, imageGenReference: 'data:image/png;base64,ref'} as UserProfile;
    const userBlob = new Blob(['user'], {type: 'image/png'});
    vi.mocked(imageValueToBlob).mockResolvedValue(userBlob);
    vi.mocked(generateChatImage).mockResolvedValue(new Blob(['image'], {type: 'image/png'}));
    vi.mocked(persistGeneratedImage).mockResolvedValue('blobref:user-ref');
    response({kind: 'none', npcActions: [{kind: 'post', name: '阿花', text: '今天和小雨一起看晚霞',
        imageCards: [{caption: '晚霞', description: '天台上的两个人影'}]}]});
    const result = await refreshFriendFeed(relatedUser, imageApi, undefined, undefined, () => 0);
    expect(result.message).toBe('新动态已送达');
    expect(generateChatImage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(generateChatImage).mock.calls[0][0].userReference).toBe(userBlob);
});
it('detects when a post mentions the user by name, but ignores one-character names', () => {
    expect(friendFeedMentionsUser({text: '和小雨散步'}, ['小雨'])).toBe(true);
    expect(friendFeedMentionsUser({text: '今天天气好', imageCards: [{caption: '', description: '小雨在窗边'}]}, ['小雨'])).toBe(true);
    expect(friendFeedMentionsUser({text: '今天天气好'}, ['小雨', ''])).toBe(false);
    expect(friendFeedMentionsUser({text: '雨'}, ['雨'])).toBe(false);
});
it.each(['immediate', 'refresh', 'recognized'] as const)('uses the observer’s account knowledge in the actual %s comment request', async mode => {
    await publicSettings({userAccounts: [{id:'private-alt', name:'岛上风', bio:'收集贝壳', purpose:'秘密用途', tags:[]}]});
    await DB.saveMessage({charId:a.id, role:'user', type:'text', content:'只有私聊才说过的暗号', timestamp:Date.now()});
    await mutateFriendFeed(feed => {
        feed.posts.push({id:'beach', circleId:'public', authorId:b.id, authorName:b.name, text:'退潮了',
            audienceIds:[a.id,b.id], createdAt:1, comments:[{id:'sand',authorId:b.id, authorName:b.name, text:'沙滩上有什么？', createdAt:2}]});
    });
    const alias = friendAccountRef(await readFriendFeed(), {authorId:'user', accountId:'private-alt'})!;
    if (mode === 'recognized') await updateFriendRelation({kind:'known', viewerId:a.id, targetId:alias.id, value:true});
    const trigger = await commentOnFriendPost('beach', user.name, '看到了小螃蟹', undefined, () => 0, {kind:'local', id:'sand'}, 'private-alt');
    response({kind:'comment', postId:'beach', comment:'岛上风，螃蟹是什么颜色？', replyToCommentId:trigger});
    if (mode === 'refresh') await refreshFriendFeed(user, api, undefined, undefined, () => 0, 'beach');
    else await runImmediateFriendReplies('beach', user, api, undefined, trigger);
    expect(safeFetchJson).toHaveBeenCalledTimes(1);
    const request = JSON.parse(vi.mocked(safeFetchJson).mock.calls[0][1]!.body as string);
    const sent = JSON.stringify(request.messages);
    for (const expected of ['岛上风','收集贝壳','看到了小螃蟹','只有阿白的设定']) expect(sent).toContain(expected);
    for (const secret of ['private-alt','秘密用途']) expect(sent).not.toContain(secret);
    for (const personal of [user.name,'只有私聊才说过的暗号']) expect(sent.includes(personal)).toBe(mode === 'recognized');
    expect(knowsFriendAccount(await readFriendFeed(), a.id, alias)).toBe(mode === 'recognized');
    const cards = (await DB.getMessagesByCharId(a.id,true)).filter(m => m.type === 'friend_feed_card');
    expect(cards).toHaveLength(1);
    expect(cards[0].content).toContain('岛上风');
    expect(cards[0].content).not.toContain(user.name);
});
it.each(['main','evening'])('publishes a manual refresh when the model echoes its own public %s account ID',async accountId=>{
    await publicSettings({identities:{[a.id]:{nickname:'白桃汽水',tags:[],accounts:[{id:'evening',name:'晚间茶话',purpose:'日常',tags:[]}]}}});
    const feed=await readFriendFeed(),id=feed.accountGraph!.accounts.find(r=>r.ownerId===a.id&&r.accountId===accountId)!.id;
    response({kind:'post',accountId:id,text:'傍晚把窗台收拾好了'});
    const result=await refreshFriendFeed(user,api,undefined,undefined,()=>0);
    expect(result.message).toBe('新动态已送达');expect(safeFetchJson).toHaveBeenCalledTimes(1);
    expect((await readFriendFeed()).posts[0]).toMatchObject({authorId:a.id,accountId,authorName:accountId==='main'?'白桃汽水':'晚间茶话'});
});
it('uses the saved app API atomically for refresh, honors stream/temperature and keeps credentials out of material',async()=>{
    await publicSettings();
    const charApi={...api,model:'character-model',apiKey:'character-secret'};
    await DB.saveCharacter({...a,dialogueApi:charApi});
    const appApi={baseUrl:'https://bibi.invalid/v1',model:'bibi-model',apiKey:'',stream:true,temperature:.4};
    await saveFriendFeedApi(appApi);
    response({kind:'post',text:'独立接口发来的日常'});
    await refreshFriendFeed(user,api,undefined,undefined,()=>0);
    const [url,init]=vi.mocked(safeFetchJson).mock.calls[0];
    expect(url).toBe('https://bibi.invalid/v1/chat/completions');
    expect(init!.headers).toMatchObject({Authorization:'Bearer sk-none'});
    const body=JSON.parse(String(init!.body));
    expect(body).toMatchObject({model:'bibi-model',stream:true,temperature:.4});
    expect(JSON.stringify(body.messages)).not.toContain('character-secret');
    expect(JSON.stringify(await readFriendFeed())).not.toContain('bibi-model');
    expect((await DB.getMessagesByCharId(a.id,true))[0].type).toBe('friend_feed_card');
    await saveFriendFeedApi(null);
    expect((await resolveFriendFeedApi(api,{...a,dialogueApi:charApi})).model).toBe('character-model');
    expect((await resolveFriendFeedApi(api,a)).model).toBe('test');
});
it.each([{count:2,kind:'self'}, {count:5,kind:'self'}, {count:5,kind:'stranger'}] as const)(
    'refreshes a $count-post $kind batch in one request, keeping NPC posts out of personal cards', async ({count,kind}) => {
        await publicSettings({contentWeights:defaultFriendFeedSettings().contentWeights});
        const rolls=[0,kind==='self'?0:.99,count===2?0:.99];
        const npcCount=count-(kind==='self'?1:0);
        response({kind:kind==='self'?'post':'none',text:kind==='self'?'本人新动态':undefined,
            npcActions:Array.from({length:npcCount},(_,i)=>({kind:'post',name:`新路人${i}`,text:`独立生活${i}`}))});
        await refreshFriendFeed(user,api,undefined,undefined,()=>rolls.shift()??0);
        expect(safeFetchJson).toHaveBeenCalledTimes(1);
        const feed=await readFriendFeed();expect(feed.posts).toHaveLength(count);
        expect(feed.posts.filter(p=>p.authorKind==='npc')).toHaveLength(npcCount);
        expect(await DB.getMessagesByCharId(a.id,true)).toHaveLength(kind==='self'?1:0);
        const prompt=JSON.stringify(vi.mocked(safeFetchJson).mock.calls[0]);
        expect(prompt).toContain(`本轮目标生成 ${count}`);
        // The larger homepage batch must not increase the ambient browsing quota.
        const ambient=(await prepareFriendFeedEmotionTask(a.id,()=>0))!;
        await landFriendFeedEmotionAction(a.id,{requestId:ambient.id,kind:'none',npcActions:
            Array.from({length:4},(_,i)=>({kind:'post',name:`另路人${i}`,text:'环境浏览'}))},'emotion');
        expect((await readFriendFeed()).posts.filter(p=>p.text==='环境浏览').length).toBeLessThanOrEqual(3);
    });
it('keeps a homepage refresh to the author when fictional contacts are disabled',async()=>{
    await publicSettings({contentWeights:defaultFriendFeedSettings().contentWeights});
    await DB.saveCharacter({...a,phoneState:{allowFictionalContacts:false}} as CharacterProfile);
    response({kind:'post',text:'只由本人发帖'});
    await refreshFriendFeed(user,api,undefined,undefined,()=>0);
    expect((await readFriendFeed()).posts).toHaveLength(1);
    expect(JSON.stringify(vi.mocked(safeFetchJson).mock.calls[0])).toContain('本轮目标生成 1 条');
});
it('merges old groups once, preserving posts, tombstones and conservative real-content grants', async () => {
    const left = await saveFriendCircle({name: '古代', description: '旧背景', memberIds: [a.id], realContentEnabled: true});
    const right = await saveFriendCircle({name: '现代', description: '', memberIds: [b.id]});
    const post = await publishFriendPost(left, user.name, '公开动态');
    await publishFriendPost(right, user.name, '另一位的公开动态');
    await mutateFriendFeed(f => {f.hiddenSources = [`${left}:user:123`]; f.weiboStreams = [{circleId: left, enabled: true, since: 20, generation: 'old'}];});
    await ensurePublicFriendFeed(); await ensurePublicFriendFeed();
    const feed = await readFriendFeed();
    expect(feed.circles).toHaveLength(1); expect(feed.archivedCircles).toHaveLength(2);
    expect(feed.posts[0].id).toBe(post); expect(friendPostsForCharacter(feed, b.id)).toHaveLength(2);
    expect(feed.circles[0].realContentEnabled).toBe(false); expect(feed.hiddenSources).toEqual(['public:user:123']);
    expect(feed.weiboStreams?.[0]).toMatchObject({circleId: 'public', enabled: true, initialized: false});
    const c = {...a, id: 'public-new'}; await DB.saveCharacter(c);
    expect(friendPostsForCharacter(await readFriendFeed(), c.id)).toHaveLength(2);
    expect(await DB.getMessagesByCharId(a.id, true)).toHaveLength(0);
});
it('weights exclude zeros and invalid values, and account normalization caps at three unique aliases', () => {
    expect(weightedFriendPick([{value: 'off', weight: 0}], () => 0)).toBeUndefined();
    expect(weightedFriendPick([{value: 'off', weight: 0}, {value: 'a', weight: 1}, {value: 'b', weight: 3}], () => .5)).toBe('b');
    const settings = resolveFriendFeedSettings({identities: {[a.id]: {tags: ['咖啡', '咖啡'], accounts: Array.from({length: 5}, (_, i) => ({id: String(i), name: '号' + i, purpose: '', tags: []}))}}, characterWeights: {[a.id]: -1}});
    expect(settings.identities[a.id].accounts).toHaveLength(3); expect(settings.identities[a.id].tags).toEqual(['咖啡']); expect(settings.characterWeights[a.id]).toBe(0);
});
it('calls only the rolled character with own context and remembers its chosen account', async () => {
    await publicSettings({identities: {[a.id]: {tags: ['咖啡师'], accounts: [{id: 'work', name: '今日营业', purpose: '职业号，只发咖啡工作', tags: ['咖啡']}]}}});
    await DB.saveMessage({charId: a.id, role: 'user', type: 'text', content: '只给阿白的秘密原文', timestamp: Date.now()});
    await DB.saveMessage({charId: b.id, role: 'user', type: 'text', content: '只给阿绿的秘密原文', timestamp: Date.now()});
    response({kind: 'post', accountId: 'work', text: '今天研磨调细了一格。'});
    const result = await refreshFriendFeed(user, api, undefined, undefined, () => 0);
    expect(safeFetchJson).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify(JSON.parse(vi.mocked(safeFetchJson).mock.calls[0][1]!.body as string).messages);
    expect(sent).toContain('只给阿白的秘密原文'); expect(sent).not.toContain('只给阿绿的秘密原文');
    expect(sent).toContain('职业号，只发咖啡工作'); expect(sent).toContain('陌生网友');
    const feed = await readFriendFeed(), post = feed.posts.at(-1)!;
    expect(post).toMatchObject({authorId: a.id, accountId: 'work', authorName: '今日营业', accountTags: ['咖啡']});
    expect((await DB.getMessagesByCharId(a.id, true)).at(-1)?.content).toContain('使用账号「今日营业」');
    expect(await DB.getMessagesByCharId(b.id, true)).toHaveLength(1);
    expect(feed.refreshLease).toBeUndefined(); expect(result.message).toBe('新动态已送达');
});
it('NPC refresh can publish several strangers but creates no autobiographical cards', async () => {
    await publicSettings({contentWeights: {self: 0, related: 0, stranger: 100}});
    response({kind: 'none', npcActions: [{kind: 'post', name: '雨天跑步', text: '今天只跑了三公里。'}, {kind: 'post', name: '橘猫', text: '新买的杯子很好看。'}]});
    await refreshFriendFeed(user, api, undefined, undefined, () => 0);
    expect((await readFriendFeed()).posts).toHaveLength(2);
    expect(await DB.getMessagesByCharId(a.id, true)).toHaveLength(0);
    expect(await DB.getMessagesByCharId(b.id, true)).toHaveLength(0);
    expect(JSON.stringify(vi.mocked(safeFetchJson).mock.calls[0])).toContain('完全无关的陌生网友');
});
it('no enabled pool means no API call; failures preserve synced content and release the refresh lock', async () => {
    await publicSettings({characterWeights: {[a.id]: 0, [b.id]: 0}});
    await refreshFriendFeed(user, api); expect(safeFetchJson).not.toHaveBeenCalled();
    await publicSettings(); await publishFriendPost('public', user.name, '保留这条');
    vi.mocked(safeFetchJson).mockRejectedValue(new Error('offline'));
    await expect(refreshFriendFeed(user, api, undefined, undefined, () => 0)).rejects.toThrow('offline');
    expect((await readFriendFeed()).posts).toHaveLength(1); expect((await readFriendFeed()).refreshLease).toBeUndefined();
});
it('rejects cross-account impersonation and stale refresh leases atomically', async () => {
    await publicSettings({identities: {[b.id]: {tags: [], accounts: [{id: 'other', name: '绿的小号', purpose: '', tags: []}]}}});
    await mutateFriendFeed(f => {f.refreshLease = {id: 'first', until: Date.now() + 100000};});
    const task = (await prepareFriendFeedEmotionTask(a.id, () => 0, undefined, 'refresh', 'self'))!;
    expect(await landFriendFeedEmotionAction(a.id, {requestId: task.id, kind: 'post', accountId: 'other', text: '冒名'}, 'refresh')).toBe(false);
    const next = (await prepareFriendFeedEmotionTask(a.id, () => 0, undefined, 'refresh', 'self'))!;
    await mutateFriendFeed(f => {f.refreshLease = {id: 'next', until: Date.now() + 100000};});
    expect(await landFriendFeedEmotionAction(a.id, {requestId: next.id, kind: 'post', text: '迟到'}, 'refresh')).toBe(false);
    expect((await readFriendFeed()).posts).toHaveLength(0); expect(await DB.getMessagesByCharId(a.id, true)).toHaveLength(0);
});
it('a second entry cannot start a concurrent refresh', async () => {
    await publicSettings();
    let release!: () => void;
    const waiting = new Promise<void>(resolve => {release = resolve;});
    let started!: () => void;
    const ready = new Promise<void>(resolve => {started = resolve;});
    vi.mocked(safeFetchJson).mockImplementation(async () => {started(); await waiting; return {choices: [{message: {content: '{"friendFeedAction":null}'}}]};});
    const first = refreshFriendFeed(user, api, undefined, undefined, () => 0); await ready;
    await expect(refreshFriendFeed(user, api)).rejects.toThrow('请等这次刷新完成');
    release(); await first; expect(safeFetchJson).toHaveBeenCalledTimes(1);
});

it('prioritizes normalized shared topics and real contacts, excluding zero weights and blocked relationships',()=>{
    const c={...a,id:'c',name:'路过的角色'};
    const settings=resolveFriendFeedSettings({identities:{[a.id]:{tags:['#摄影'],accounts:[]},[b.id]:{tags:['＃摄影'],accounts:[]}}});
    const post={authorId:a.id,accountTags:['摄影']} as any;
    expect(friendCommentPool([a,b,c],post,settings).map(c=>c.id)).toEqual([b.id]);
    const blocked={...b,phoneState:{contacts:[{kind:'real',linkedCharId:a.id,status:'blocked'}]}} as CharacterProfile;
    expect(friendCommentPool([a,blocked,c],post,settings).map(c=>c.id)).toEqual([a.id,'c']);
    const related={...a,phoneState:{contacts:[{kind:'real',linkedCharId:'c',status:'friend'}]}} as CharacterProfile;
    settings.characterWeights[b.id]=0;
    expect(friendCommentPool([related,b,c],post,settings).map(c=>c.id)).toEqual(['c']);
});

it('refreshes one post with one related character context, writes its comment card and the owner receipt',async()=>{
    await publicSettings({characterWeights:{[a.id]:10,[b.id]:10},identities:{[a.id]:{tags:['摄影'],accounts:[]},[b.id]:{tags:['摄影'],accounts:[]}}});
    const id=await publishFriendPost('public',user.name,'摄影散步');
    await mutateFriendFeed(f=>{Object.assign(f.posts[0],{authorId:b.id,authorName:b.name,accountTags:['摄影']});});
    await DB.saveMessage({charId:a.id,role:'user',type:'text',content:'仅阿白的上下文',timestamp:Date.now()});
    await DB.saveMessage({charId:b.id,role:'user',type:'text',content:'仅阿绿的秘密',timestamp:Date.now()});
    response({kind:'comment',postId:id,comment:'下次试试傍晚的光线。'});
    await refreshFriendFeed(user,api,undefined,undefined,()=>0,id);
    expect(safeFetchJson).toHaveBeenCalledTimes(1);
    const sent=JSON.stringify(vi.mocked(safeFetchJson).mock.calls[0]);expect(sent).toContain('仅阿白的上下文');expect(sent).not.toContain('仅阿绿的秘密');
    expect((await readFriendFeed()).posts[0].comments[0]).toMatchObject({authorId:a.id,text:'下次试试傍晚的光线。'});
    expect((await DB.getMessagesByCharId(a.id,true)).at(-1)?.content).toContain('下次试试');
    expect((await DB.getMessagesByCharId(b.id,true)).at(-1)?.content).toContain('下次试试');
});

it('selects another eligible character before requesting a consecutive self comment',async()=>{
    await publicSettings({characterWeights:{[a.id]:10,[b.id]:10}});
    const id=await publishFriendPost('public',user.name,'晚饭');
    await mutateFriendFeed(f=>{f.posts[0].comments.push({id:'last',authorId:a.id,authorName:a.name,text:'好香',createdAt:Date.now()-1000});});
    response({kind:'comment',postId:id,comment:'今天做了什么菜？'});
    await refreshFriendFeed(user,api,undefined,undefined,()=>0,id);
    expect(safeFetchJson).toHaveBeenCalledOnce();
    expect((await readFriendFeed()).posts[0].comments.at(-1)?.authorId).toBe(b.id);
});
it('does not call the API or enable a zero-weight character when only the last commenter can participate',async()=>{
    await publicSettings();
    const id=await publishFriendPost('public',user.name,'晚饭');
    await mutateFriendFeed(f=>{f.posts[0].comments.push({id:'last',authorId:a.id,authorName:a.name,text:'好香',createdAt:Date.now()-1000});});
    const result=await refreshFriendFeed(user,api,undefined,undefined,()=>0,id);
    expect(result.message).toContain('未调用 API');expect(safeFetchJson).not.toHaveBeenCalled();
    expect((await readFriendFeed()).refreshLease).toBeUndefined();
});
it('still permits an NPC-only round when its host wrote the last comment',async()=>{
    await publicSettings({contentWeights:{self:0,related:100,stranger:0}});
    const id=await publishFriendPost('public',user.name,'晚饭');
    await mutateFriendFeed(f=>{f.posts[0].comments.push({id:'last',authorId:a.id,authorName:a.name,text:'好香',createdAt:Date.now()-1000});});
    response({kind:'none',npcActions:[{kind:'comment',name:'围观饭友',postId:id,text:'想要菜谱'}]});
    await refreshFriendFeed(user,api,undefined,undefined,()=>0,id);
    expect(safeFetchJson).toHaveBeenCalledOnce();
    expect((await readFriendFeed()).posts[0].comments.at(-1)?.authorName).toBe('围观饭友');
});
it('retains the post owner for relationship checks when excluding that owner from consecutive comments',async()=>{
    await publicSettings({characterWeights:{[a.id]:10,[b.id]:10}});
    await DB.saveCharacter({...b,phoneState:{contacts:[{kind:'real',linkedCharId:a.id,status:'blocked'}]}} as CharacterProfile);
    const id=await publishFriendPost('public',user.name,'晚饭');
    await mutateFriendFeed(f=>{Object.assign(f.posts[0],{authorId:a.id,authorName:a.name});
        f.posts[0].comments.push({id:'last',authorId:a.id,authorName:a.name,text:'自己补充',createdAt:Date.now()-1000});});
    const result=await refreshFriendFeed(user,api,undefined,undefined,()=>0,id);
    expect(result.message).toContain('未调用 API');expect(safeFetchJson).not.toHaveBeenCalled();
});
it('keeps NPC comments and skips the host comment when an NPC-only round gets both',async()=>{
    await publicSettings({contentWeights:{self:0,related:100,stranger:0}});
    const id=await publishFriendPost('public',user.name,'晒一下晚饭');
    response({kind:'comment',accountId:'main',postId:id,comment:'我也想吃',npcActions:[{kind:'comment',name:'路过网友',postId:id,text:'看起来好香'}]});
    const result=await refreshFriendFeed(user,api,undefined,undefined,()=>0,id);
    expect(result.message).toBe('新评论已送达（1 条不符合本轮要求，已略过）');
    expect((await readFriendFeed()).posts[0].comments).toMatchObject([{authorKind:'npc',authorName:'路过网友',text:'看起来好香'}]);
    expect(await DB.getMessagesByCharId(a.id,true)).toHaveLength(0);
});
it.each(['related','stranger'] as const)('sends no private chat or memories in a %s NPC-only comment round',async kind=>{
    await DB.saveCharacter({...a,memories:[{id:'m1',date:'2026-11-01',summary:'只在记忆里的私事',mood:'calm'}]} as CharacterProfile);
    await publicSettings({contentWeights:{self:0,related:kind==='related'?100:0,stranger:kind==='stranger'?100:0}});
    const id=await publishFriendPost('public',user.name,'今天下雨');
    await DB.saveMessage({charId:a.id,role:'user',type:'text',content:'只在私聊说过的话',timestamp:Date.now()});
    response({kind:'none',npcActions:[]});
    await refreshFriendFeed(user,api,undefined,undefined,()=>0,id);
    const sent=JSON.stringify(vi.mocked(safeFetchJson).mock.calls[0]);
    expect(sent).toContain('今天下雨');
    expect(sent).toContain('整份 JSON 的请求上限为 8000 tokens');
    expect(sent).not.toContain('只在私聊说过的话');expect(sent).not.toContain('只在记忆里的私事');
    expect(sent.includes('只有阿白的设定')).toBe(kind==='related');
});
it('refreshes related NPC comments with the host contacts, without autobiographical cards or new posts',async()=>{
    await DB.saveCharacter({...a,phoneState:{contacts:[{id:'npc-one',name:'小巷咖啡店员',kind:'npc',status:'friend',note:'不可公开的私事'}]}} as CharacterProfile);
    await publicSettings({contentWeights:{self:0,related:100,stranger:0}});
    const id=await publishFriendPost('public',user.name,'今天喝什么？');
    response({kind:'none',npcActions:[{kind:'comment',name:'小巷咖啡店员',postId:id,text:'来杯拿铁？'}]});
    await refreshFriendFeed(user,api,undefined,undefined,()=>0,id);
    const feed=await readFriendFeed();expect(feed.posts).toHaveLength(1);expect(feed.posts[0].comments).toHaveLength(1);
    expect(await DB.getMessagesByCharId(a.id,true)).toHaveLength(0);
    const sent=JSON.stringify(vi.mocked(safeFetchJson).mock.calls[0]);expect(sent).toContain('小巷咖啡店员');expect(sent).not.toContain('不可公开的私事');
});

it('rejects off-target comments and new posts, and does not read real posts without permission',async()=>{
    await publicSettings();const id=await publishFriendPost('public',user.name,'目标');const other=await publishFriendPost('public',user.name,'另一条');
    response({kind:'comment',postId:other,comment:'不该串到这里'});
    await expect(refreshFriendFeed(user,api,undefined,undefined,()=>0,id)).rejects.toThrow('未发布');
    response({kind:'post',text:'不该新发动态'});
    expect((await refreshFriendFeed(user,api,undefined,undefined,()=>0,id)).message).toBe('刷新完成，这次朋友们没有新回应（1 条不符合本轮要求，已略过）');
    expect((await readFriendFeed()).posts).toHaveLength(2);
    await mutateFriendFeed(f=>{f.posts[0].authorKind='external';f.posts[0].source={platform:'weibo',accountId:'123456',externalId:'111111',url:'https://weibo.com/123456/111111',author:'外部',text:'真实材料',fetchedAt:Date.now(),publishedAt:Date.now(),truncated:false};});
    vi.mocked(safeFetchJson).mockClear();await refreshFriendFeed(user,api,undefined,undefined,()=>0,id);expect(safeFetchJson).not.toHaveBeenCalled();
});

it('publishes a complete bare action with alternate fields at the higher output allowance',async()=>{
    await publicSettings();
    vi.mocked(safeFetchJson).mockImplementation(async(_url,init)=>{
        const body=JSON.parse(init!.body as string);
        const match=JSON.stringify(body.messages).match(/\\"requestId\\":\\"([^"\\]+)\\"/)!;
        expect(body.max_tokens).toBe(16000);
        expect(JSON.stringify(body.messages)).toContain(`整份 JSON 的请求上限为 ${body.max_tokens} tokens`);
        return {choices:[{message:{content:JSON.stringify({request_id:match[1],kind:' POST ',content:'风'.repeat(4000)})}}]};
    });
    await refreshFriendFeed(user,api,undefined,undefined,()=>0);
    expect((await readFriendFeed()).posts[0].text).toHaveLength(4000);expect(safeFetchJson).toHaveBeenCalledOnce();
});

it('reports missing post text separately from the actual character limit on refresh',async()=>{
    await publicSettings();
    response({kind:'post'});
    await expect(refreshFriendFeed(user,api,undefined,undefined,()=>0)).rejects.toThrow('缺少可发布的正文');
    response({kind:'post',text:'甲'.repeat(4001)});
    await expect(refreshFriendFeed(user,api,undefined,undefined,()=>0)).rejects.toThrow('4001 字，超过本轮 4000 字上限');
    response({kind:'post',text:null,content:'换一种写法也能发布',imageCards:[]});
    await refreshFriendFeed(user,api,undefined,undefined,()=>0);
    expect((await readFriendFeed()).posts[0].text).toBe('换一种写法也能发布');
});

it.each([
    ['self', 2], ['self', 5], ['stranger', 2], ['stranger', 5],
] as const)('refresh examples match the actual %s round quota of %i rather than teaching a one-person response', async (kind, count) => {
    await publicSettings({contentWeights:kind==='self'?{self:100,related:1,stranger:0}:{self:0,related:0,stranger:100}});
    response({kind:'none',npcActions:[]});
    const rolls=[0,0,count===5?.99:0];
    await refreshFriendFeed(user,api,undefined,undefined,()=>rolls.shift()??0);
    const body=JSON.parse(vi.mocked(safeFetchJson).mock.calls[0][1]!.body as string);
    const prompt=body.messages.map((m:any)=>typeof m.content==='string'?m.content:JSON.stringify(m.content)).join('\n');
    const example=JSON.parse(prompt.split('本次刷新请按这个可直接解析的结构填写，不要输出上面的选项说明文字：')[1].split('。有路人新帖时')[0]).friendFeedAction;
    expect(example.kind).toBe(kind==='self'?'post':'none');
    expect(example.npcActions).toHaveLength(count-(kind==='self'?1:0));
    expect(example.npcActions.every((p:any)=>p.kind==='post')).toBe(true);
    expect(new Set(example.npcActions.map((p:any)=>p.name)).size).toBe(example.npcActions.length);
    expect(prompt).toContain('不再从 2～5 中重新选人数');
    if(kind==='stranger'){
        expect(prompt).toContain('不借用世界书已有 NPC 的名字、身份或关系');
        expect(prompt).not.toContain('可优先让原 NPC 接话');
    }
    expect(safeFetchJson).toHaveBeenCalledTimes(1);
    expect((await readFriendFeed()).posts).toHaveLength(0);
});
