// @vitest-environment jsdom
import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import FriendFeedApp from '../apps/FriendFeedApp';
import FriendFeedNotification from '../components/os/FriendFeedNotification';
import {enqueueFriendUserNotice,friendUserInbox,requestFriendInbox} from './friendFeedInbox';
import {DB} from './db';
import {FRIEND_FEED_KEY, importFriendSource, emptyFriendFeed, publishFriendPost, saveFriendCircle, readFriendFeed} from './friendFeed';
import {handleLocalBack} from './localBackHandlers';
import {INSTALLED_APPS} from '../constants';
import {AppID} from '../types';
import {runImmediateFriendReplies} from './friendFeedReplies';
import {saveFriendFeedSettings} from './friendFeed';
import {friendAccountRef,knowsFriendAccount} from './friendFeedGraph';
import {defaultFriendFeedSettings} from './friendFeedSettings';
import {saveTikHubKey, readTikHubKey} from './tikhub';
import {mutateFriendFeed} from './friendFeed';
import FriendFeedImages from '../apps/FriendFeedImages';
import {refreshFriendFeed} from './friendFeedRefresh';
import * as imageFiles from './file';
import {FRIEND_FEED_API_KEY, readFriendFeedApi} from './friendFeedApi';

const m = vi.hoisted(() => ({close: vi.fn(), open:vi.fn(), userProfile:{name:'小雨',avatar:''}, chars: [
    {id: 'feed-ui-b', name: '小白', avatar: '', description: '', systemPrompt: '', memories: []},
    {id: 'feed-ui-c', name: '小绿', avatar: '', description: '', systemPrompt: '', memories: []},
]}));
vi.mock('../context/OSContext', () => ({useOS: () => ({characters: m.chars, userProfile: m.userProfile, closeApp: m.close, openApp:m.open,
    addToast: vi.fn(), addApiPreset: vi.fn(), updateApiPreset: vi.fn(), removeApiPreset: vi.fn(), saveModels: vi.fn(), availableModels: [],
    apiPresets:[{id:'bibi-test',name:'哔哔测试预设',config:{baseUrl:'https://bibi.invalid/v1',apiKey:'test-only',model:'test-bibi'}}]})}));
vi.mock('./friendFeedReplies', () => ({runImmediateFriendReplies: vi.fn()}));
vi.mock('./friendFeedRefresh', () => ({refreshFriendFeed: vi.fn(async()=>({message:'刷新完成',warnings:[]}))}));
vi.mock('../apps/Chat', () => ({default: () => React.createElement('div', null, '原有信息页面')}));
vi.mock('../apps/room3d/HomePhotoMode', () => ({default: () => React.createElement('div', null, '原有相机页面')}));
const editor = {setPhoneReply: vi.fn(), getHomeScene: () => ({present: true, roomName: '客厅'})};
let hosts: HTMLElement[], roots: ReturnType<typeof createRoot>[];
async function settle(host: HTMLElement) {
    for (let attempt = 0; attempt < 100; attempt++) {
        await act(async () => {await new Promise(resolve => setTimeout(resolve, 10));});
        if (!host.querySelector('.friend-feed-loading,.home-phone-loading')) return;
    }
    throw new Error('哔哔未完成读取');
}
async function render(component: React.ReactNode) {
    const host = document.createElement('div'); document.body.append(host); hosts.push(host);
    const root = createRoot(host); roots.push(root);
    await act(async () => {root.render(component);});
    await settle(host);
    return host;
}
async function click(host: HTMLElement, text: string) {
    const button = [...host.querySelectorAll('button')].find(b => b.textContent?.includes(text) || b.getAttribute('aria-label') === text);
    expect(button, text).toBeTruthy();
    await act(async () => {button!.click(); await new Promise(resolve => setTimeout(resolve, 15));});
    await settle(host);
}
// 删除确认是挂在 body 上的全站确认弹窗，不在 host 里
async function confirmDialog(host: HTMLElement, text: string) {
    const button = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.trim() === text);
    expect(button, text).toBeTruthy();
    await act(async () => {button!.click(); await new Promise(resolve => setTimeout(resolve, 30));});
    await settle(host);
}
beforeEach(async () => {
    hosts = []; roots = []; vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    localStorage.clear();sessionStorage.clear();
    m.userProfile={name:'小雨',avatar:''};
    await DB.saveAsset(FRIEND_FEED_KEY, JSON.stringify(emptyFriendFeed()));
    await DB.saveAsset(FRIEND_FEED_API_KEY, 'null');
    for (const char of m.chars) await DB.saveCharacter(char);
});

it('creates user aliases, selects their posting identity and manages per-character disclosure',async()=>{
    await mutateFriendFeed(feed=>{feed.setupSeen=true;});
    const host=await render(React.createElement(FriendFeedApp));
    const changeValue=async(selector:string,value:string)=>{
        const field=host.querySelector(selector) as HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement;
        expect(field,selector).not.toBeNull();
        await act(async()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value')!.set!.call(field,value);field.dispatchEvent(new Event(field.tagName==='SELECT'?'change':'input',{bubbles:true}));});
    };
    await click(host,'哔哔设置');await click(host,'我的账号与小号');await click(host,'添加我的小号');
    await changeValue('[aria-label="我的小号 1 账号名"]','午夜电台');
    await changeValue('[aria-label="我的小号 1 公开简介"]','记录深夜听到的歌');
    await click(host,'保存设置');
    const alias=(await readFriendFeed()).settings!.userAccounts![0];expect(alias.name).toBe('午夜电台');
    await click(host,'关注与身份关系');
    const publicId=friendAccountRef(await readFriendFeed(),{authorId:'user',accountId:alias.id})!.id;
    await changeValue('[aria-label="发起关注的账号"]',publicId);
    const check=host.querySelector('[aria-label="小白知道午夜电台是我"]') as HTMLInputElement;
    expect(check.checked).toBe(false);
    await act(async()=>{check.click();await new Promise(r=>setTimeout(r,25));});
    expect(knowsFriendAccount(await readFriendFeed(),m.chars[0].id,friendAccountRef(await readFriendFeed(),{authorId:'user',accountId:alias.id})!)).toBe(true);
    expect(knowsFriendAccount(await readFriendFeed(),m.chars[1].id,friendAccountRef(await readFriendFeed(),{authorId:'user',accountId:alias.id})!)).toBe(false);
    await act(async()=>{handleLocalBack();});await act(async()=>{handleLocalBack();});
    await click(host,'分享今天的新鲜事');
    await changeValue('[aria-label="发言账号"]',alias.id);await changeValue('form textarea','今晚的歌真好听');
    await click(host,'发布动态');
    const published=(await readFriendFeed()).posts.find(p=>p.text==='今晚的歌真好听')!;
    expect(published).toMatchObject({authorId:'user',accountId:alias.id,authorName:'午夜电台'});
    await click(host,'查看午夜电台的主页');
    expect(host.querySelector('[aria-label="我的账号"]')).not.toBeNull();
    expect(host.querySelector('.ff-profile-bio')?.textContent).toBe('记录深夜听到的歌');
    expect(runImmediateFriendReplies).not.toHaveBeenCalled();expect(refreshFriendFeed).not.toHaveBeenCalled();
});

it.each(['island','moments','insta','journal','weibo','twitter'] as const)('keeps text-only image cards interactive in %s posts and details',async theme=>{
    const circle=await saveFriendCircle({name:'预览',description:'',memberIds:m.chars.map(c=>c.id)});
    await publishFriendPost(circle,'小雨','无配图的文字');
    await mutateFriendFeed(feed=>{feed.posts.push({id:'image-card',circleId:circle,authorId:m.chars[0].id,authorName:'小白',text:'',createdAt:Date.now(),audienceIds:m.chars.map(c=>c.id),comments:[],imageCards:[{caption:'窗边',description:'阳光穿过玻璃水杯，猫的耳朵挤进画面。'}]});});
    await saveFriendFeedSettings({...defaultFriendFeedSettings(),theme});
    const host=await render(React.createElement(FriendFeedApp));
    const card=host.querySelector('.ff-image-card') as HTMLDetailsElement;
    expect(card).not.toBeNull();expect(card.querySelector('img')).toBeNull();
    await act(async()=>{card.querySelector('summary')!.click();});
    expect(card.open).toBe(true);expect(host.querySelector('.ff-post-detail')).toBeNull();
    await act(async()=>{card.querySelector('summary')!.click();});expect(card.open).toBe(false);
    if(theme==='weibo'||theme==='twitter') {await click(host,'图片');expect(host.textContent).not.toContain('无配图的文字');expect(host.querySelector('.ff-image-card')).not.toBeNull();}
    const post=host.querySelector('.ff-image-card')!.closest('article')!;
    await act(async()=>{post.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));});
    expect(host.querySelector('.ff-post-detail .ff-image-card')?.textContent).toContain('猫的耳朵');
    expect(runImmediateFriendReplies).not.toHaveBeenCalled();expect(refreshFriendFeed).not.toHaveBeenCalled();
});

it('separates preference pages and returns through real-content settings without exiting the app',async()=>{
    await mutateFriendFeed(feed=>{feed.setupSeen=true;});
    const host=await render(React.createElement(FriendFeedApp));
    await click(host,'哔哔设置');
    expect(host.querySelector('[aria-label="设置目录"]')).not.toBeNull();
    expect(host.querySelector('input,textarea')).toBeNull();
    for (const [name,selector] of [
        ['外观与阅读','.friend-feed-theme-options'], ['互动方式','[aria-label="互动与提示词"]'],
        ['我的账号与小号','[aria-label="我的哔哔网名"]'],
        ['角色与小号','[aria-label="角色账号"]'], ['角色与内容权重','[aria-label="刷新与抽取"]'],
    ]) {
        await click(host,name);
        expect(host.querySelector(selector)).not.toBeNull();
        expect(host.querySelectorAll('.ff-preferences-section')).toHaveLength(1);
        await act(async()=>{expect(handleLocalBack()).toBe(true);});
        expect(host.querySelector('[aria-label="设置目录"]')).not.toBeNull();
        expect(m.close).not.toHaveBeenCalled();
    }
    const scroll=host.querySelector('.friend-feed-scroll')!;scroll.scrollTop=143;
    await click(host,'真实内容');
    expect(host.querySelector('.friend-feed-header h1')?.textContent).toBe('真实内容');
    expect(host.querySelector('[aria-label="真实内容权限"]')).not.toBeNull();
    expect(host.textContent).not.toContain('连接微博');expect(host.textContent).not.toContain('同步最新动态');
    await click(host,'返回上一级');
    expect(host.querySelector('[aria-label="设置目录"]')).not.toBeNull();expect(scroll.scrollTop).toBe(143);
    await click(host,'重新查看入门引导');await click(host,'选择 API');await click(host,'返回上一级');
    expect(host.querySelector('[aria-label="哔哔入门引导"]')).not.toBeNull();
    await act(async()=>{expect(handleLocalBack()).toBe(true);});
    expect(host.querySelector('[aria-label="设置目录"]')).not.toBeNull();
    await click(host,'返回上一级');expect(host.querySelector('[aria-label="设置目录"]')).toBeNull();
    expect(m.close).not.toHaveBeenCalled();
    await act(async()=>{expect(handleLocalBack()).toBe(false);});
});

it('keeps a saved local nickname while retaining the legacy Weibo profile as inert backup data',async()=>{
    const cached={uid:'123456',name:'旧微博名',avatar:'https://tvax1.sinaimg.cn/crop/old.jpg'};
    await mutateFriendFeed(feed=>{feed.settings={...defaultFriendFeedSettings(),weiboProfile:cached,userNickname:'哔哔网名'};});
    expect((await readFriendFeed()).settings?.weiboProfile).toEqual(cached);
    m.userProfile.avatar='https://archive.test/current.png';
    const host=await render(React.createElement(FriendFeedApp));
    const identity=host.querySelector('.ff-cover-profile');
    expect(identity?.querySelector('img')?.getAttribute('src')).toBe(m.userProfile.avatar);
    expect(identity?.textContent).toContain('哔哔网名');
});
it('keeps only local content filters in the Weibo and Twitter themes',async()=>{
    await saveFriendCircle({name:'单排筛选',description:'',memberIds:m.chars.map(c=>c.id)});
    for(const theme of ['weibo','twitter'] as const){
        await saveFriendFeedSettings({...defaultFriendFeedSettings(),theme});
        const host=await render(React.createElement(FriendFeedApp));
        expect(host.querySelector('.ff-source-filter')).toBeNull();
        expect([...host.querySelectorAll('.ff-social-filter button')].map(b=>b.textContent)).toEqual(['全部','图片']);
    }
});

it('keeps nickname edits local to their page and returns from relations to the settings directory',async()=>{
    await saveFriendFeedSettings({...defaultFriendFeedSettings(),userNickname:'橘子汽水',identities:{[m.chars[1].id]:{nickname:'绿灯',tags:[],accounts:[{id:'private-id',name:'半夜吃面',purpose:'匿名日常',tags:[]}]}}});
    const host=await render(React.createElement(FriendFeedApp));
    await click(host,'哔哔设置');await click(host,'我的账号与小号');
    const nickname=host.querySelector('[aria-label="我的哔哔网名"]') as HTMLInputElement;
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(nickname,'新汽水');nickname.dispatchEvent(new Event('input',{bubbles:true}));});
    await click(host,'取消');
    await click(host,'关注与身份关系');
    await act(async()=>{(host.querySelector('[aria-label="关系所属人物"]') as HTMLElement).click();});
    await click(host,'小白');
    await act(async()=>{(host.querySelector('[aria-label="关注 半夜吃面"]') as HTMLInputElement).click();await new Promise(r=>setTimeout(r,30));});
    let feed=await readFriendFeed();const source=friendAccountRef(feed,{authorId:m.chars[0].id})!,alias=friendAccountRef(feed,{authorId:m.chars[1].id,accountId:'private-id'})!;
    expect(feed.accountGraph?.follows[source.id]).toContain(alias.id);
    expect(knowsFriendAccount(feed,m.chars[0].id,alias)).toBe(false);
    await click(host,'以 小白 视角查看');
    expect(host.querySelector('.ff-relation-list')?.textContent).toContain('半夜吃面');
    expect(host.querySelector('.ff-relation-list')?.textContent).toContain('身份未知');
    expect(host.querySelector('.ff-relation-list')?.textContent).not.toContain('小绿');
    expect(host.querySelector('.ff-relation-list input[type=checkbox]')).toBeNull();
    await click(host,'管理关系');
    await act(async()=>{(host.querySelector('[aria-label="知道 半夜吃面 是谁"]') as HTMLInputElement).click();await new Promise(r=>setTimeout(r,30));});
    feed=await readFriendFeed();expect(knowsFriendAccount(feed,m.chars[0].id,alias)).toBe(true);
    await click(host,'返回上一级');
    expect(host.querySelector('[aria-label="设置目录"]')).not.toBeNull();
    await click(host,'我的账号与小号');
    expect((host.querySelector('[aria-label="我的哔哔网名"]') as HTMLInputElement).value).toBe('橘子汽水');
    await click(host,'取消');expect((await readFriendFeed()).settings?.userNickname).toBe('橘子汽水');
    expect(runImmediateFriendReplies).not.toHaveBeenCalled();expect(refreshFriendFeed).not.toHaveBeenCalled();
});

it('opens an alias profile without mixing the owner main posts and retains accounts when resetting appearance',async()=>{
    await saveFriendFeedSettings({...defaultFriendFeedSettings(),identities:{[m.chars[1].id]:{nickname:'绿灯',tags:[],accounts:[{id:'night',name:'半夜吃面',purpose:'匿名',tags:[]}]}}});
    const host=await render(React.createElement(FriendFeedApp));
    await act(async()=>{await mutateFriendFeed(feed=>{feed.posts=[
        {id:'night-post',circleId:'public',authorId:m.chars[1].id,accountId:'night',authorName:'半夜吃面',text:'深夜的面',createdAt:Date.now(),audienceIds:m.chars.map(c=>c.id),comments:[]},
        {id:'main-post',circleId:'public',authorId:m.chars[1].id,authorName:'绿灯',text:'白天的工作',createdAt:Date.now()-1,audienceIds:m.chars.map(c=>c.id),comments:[]},
    ];});await new Promise(r=>setTimeout(r,30));});
    await click(host,'查看半夜吃面的主页');
    expect(host.querySelector('.friend-feed-posts')?.textContent).toContain('深夜的面');expect(host.querySelector('.friend-feed-posts')?.textContent).not.toContain('白天的工作');
    await click(host,'哔哔设置');await click(host,'更多设置');await click(host,'恢复默认设置');await click(host,'确认恢复默认设置');await click(host,'保存设置');
    expect((await readFriendFeed()).settings?.identities[m.chars[1].id].accounts[0].name).toBe('半夜吃面');
});
afterEach(() => {act(() => roots.forEach(r => r.unmount())); hosts.forEach(h => h.remove()); vi.unstubAllGlobals(); vi.clearAllMocks();});
async function seedUserNotices(){
    const circle=await saveFriendCircle({name:'广场',description:'',memberIds:m.chars.map(c=>c.id)});
    const id=await publishFriendPost(circle,'小雨','我的咖啡动态');
    await mutateFriendFeed(feed=>{const post=feed.posts.find(p=>p.id===id)!;feed.setupSeen=true;
        for(let i=0;i<3;i++){const comment={id:`notice-${i}`,authorId:`npc:${i}`,authorName:`网友${i}`,text:`一起来聊${i}`,createdAt:Date.now()};
            post.comments.push(comment);enqueueFriendUserNotice(feed,post,comment);}});
    return id;
}
it('collapses long threads to three replies and opens a notification at its exact hidden reply',async()=>{
    const visible=vi.spyOn(document,'visibilityState','get').mockReturnValue('visible');
    const scroll=vi.fn(),original=HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView=scroll;
    try{
        const id=await seedUserNotices();
        await mutateFriendFeed(feed=>{const post=feed.posts.find(p=>p.id===id)!;const root=post.comments[0];
            post.comments=[root];feed.userInbox=[];
            for(let i=0;i<7;i++){const parent=i<3?root:post.comments.at(-1)!;const c={id:`nested-${i}`,authorId:`npc:n${i}`,authorName:`楼内网友${i}`,text:`楼内留言${i}`,createdAt:Date.now()+i,
                localReply:{id:parent.id,authorId:parent.authorId,authorName:parent.authorName,text:parent.text}};
                post.comments.push(c);enqueueFriendUserNotice(feed,post,c);}});
        const host=await render(React.createElement(FriendFeedApp));
        await act(async()=>{requestFriendInbox({postId:id});});await settle(host);
        expect(host.querySelectorAll('.ff-thread-replies [data-comment-id]')).toHaveLength(3);
        expect(friendUserInbox(await readFriendFeed()).filter(r=>!r.notice.read)).toHaveLength(4);
        await click(host,'查看全部 7 条回复');
        expect(Array.from(host.querySelectorAll('[data-comment-id]'),el=>el.getAttribute('data-level'))).toEqual(['1','2','2','2','3','3','3','3']);
        expect(host.querySelector('[data-comment-id="nested-6"] .ff-comment-to')?.textContent).toContain('@楼内网友5');
        await click(host,'收起回复');expect(host.querySelectorAll('.ff-thread-replies [data-comment-id]')).toHaveLength(3);
        await click(host,'互动提醒');await click(host,'楼内留言6');
        await act(async()=>{await new Promise(resolve=>setTimeout(resolve,45));});
        const target=host.querySelector('[data-comment-id="nested-6"]');
        expect(target?.getAttribute('data-highlighted')).toBe('true');expect(document.activeElement).toBe(target);
        expect(scroll).toHaveBeenCalledWith({block:'center',behavior:'auto'});
        expect(scroll.mock.contexts).toContain(target);
        await click(host,'收起回复');expect(host.querySelector('[data-comment-id="nested-6"]')).toBeNull();
        // The same target can be opened again while the detail page is already mounted.
        await act(async()=>{requestFriendInbox({postId:id,commentId:'nested-6'});await new Promise(resolve=>setTimeout(resolve,45));});
        await settle(host);await act(async()=>{await new Promise(resolve=>setTimeout(resolve,45));});
        expect(document.activeElement).toBe(host.querySelector('[data-comment-id="nested-6"]'));
        expect(runImmediateFriendReplies).not.toHaveBeenCalled();expect(refreshFriendFeed).not.toHaveBeenCalled();
    }finally{visible.mockRestore();HTMLElement.prototype.scrollIntoView=original;}
});
it('restores an expanded thread and its reading position after reply, edit and delete; double tap returns to the top',async()=>{
    const id=await seedUserNotices();
    await mutateFriendFeed(feed=>{
        const post=feed.posts.find(p=>p.id===id)!, root=post.comments[0];
        for(let i=0;i<8;i++) post.comments.push({id:'leaf-'+i,authorId:'npc:'+i,authorName:'楼内'+i,text:'留言'+i,createdAt:i,
            localReply:{id:root.id,authorName:root.authorName,authorId:root.authorId,text:root.text}});
    });
    vi.mocked(runImmediateFriendReplies).mockResolvedValue({commentCount:0} as any);
    const host=await render(React.createElement(FriendFeedApp));
    await act(async()=>{requestFriendInbox({postId:id});});await settle(host);
    await click(host,'查看全部 8 条回复');
    const scroll=host.querySelector<HTMLElement>('.friend-feed-scroll')!;
    for(const [action,submit] of [['回复','发表评论'],['编辑','保存修改'],['删除','删除']]){
        scroll.scrollTop=513;
        await click(host,action+'楼内6的评论');
        if(action!=='删除') await act(async()=>{
            const textarea=host.querySelector('textarea')!;
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(textarea,'更新'+action);
            textarea.dispatchEvent(new Event('input',{bubbles:true}));
        });
        if(action==='删除') await confirmDialog(host,submit); else await click(host,submit);
        expect(scroll.scrollTop).toBe(513);
        expect(host.querySelector('[data-comment-id="leaf-7"]')).not.toBeNull();
        expect(host.querySelector('.ff-thread-toggle')?.getAttribute('aria-expanded')).toBe('true');
    }
    const title=host.querySelector('.ff-detail-title')!;
    const tap=(detail:number)=>act(()=>{title.dispatchEvent(new MouseEvent('click',{bubbles:true,detail}));});
    tap(1);expect(scroll.scrollTop).toBe(513);tap(2);expect(scroll.scrollTop).toBe(0);
    expect(refreshFriendFeed).not.toHaveBeenCalled();
});

it.each(['island','moments','insta','journal','weibo','twitter'] as const)('lets the user reply to a comment in %s, cancel safely and submit into its thread',async theme=>{
    vi.mocked(runImmediateFriendReplies).mockResolvedValue({commentCount:0} as any);
    const id=await seedUserNotices();await saveFriendFeedSettings({...defaultFriendFeedSettings(),theme});
    const host=await render(React.createElement(FriendFeedApp));
    await act(async()=>{requestFriendInbox({postId:id});});await settle(host);
    await click(host,'回复网友0的评论');expect(host.querySelector('blockquote')?.textContent).toContain('一起来聊0');
    await click(host,'取消');expect(runImmediateFriendReplies).not.toHaveBeenCalled();
    await click(host,'回复网友0的评论');
    await act(async()=>{const textarea=host.querySelector('textarea')!;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(textarea,'你说的是哪种咖啡');textarea.dispatchEvent(new Event('input',{bubbles:true}));});
    await click(host,'发表评论');
    expect(runImmediateFriendReplies).toHaveBeenCalledTimes(1);
    const reply=(await readFriendFeed()).posts.find(p=>p.id===id)!.comments.at(-1)!;
    expect(reply.localReply?.id).toBe('notice-0');
    expect(host.querySelector('[aria-label="网友0的评论下的回复"]')?.textContent).toContain('你说的是哪种咖啡');
    expect(host.querySelector('form')).toBeNull();
});
it('keeps the separate NPC prompt as a settings draft until saved',async()=>{
    const host=await render(React.createElement(FriendFeedApp));await click(host,'哔哔设置');await click(host,'互动方式');
    const textarea=[...host.querySelectorAll('textarea')].find(t=>t.closest('label')?.textContent?.includes('路人怎么说话'))!;
    const old=textarea.value;
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(textarea,'只聊公开的烘焙细节');textarea.dispatchEvent(new Event('input',{bubbles:true}));});
    await click(host,'取消');await click(host,'互动方式');
    const again=[...host.querySelectorAll('textarea')].find(t=>t.closest('label')?.textContent?.includes('路人怎么说话'))!;
    expect(again.value).toBe(old);
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(again,'只聊公开的烘焙细节');again.dispatchEvent(new Event('input',{bubbles:true}));});
    await click(host,'保存设置');expect((await readFriendFeed()).settings?.npcPrompt).toBe('只聊公开的烘焙细节');
    expect(runImmediateFriendReplies).not.toHaveBeenCalled();
});
it.each(['island','moments','insta','journal','weibo','twitter'] as const)('shows a compact unread inbox in %s and reads only after opening the post',async theme=>{
    const visible=vi.spyOn(document,'visibilityState','get').mockReturnValue('visible');
    try{
        await seedUserNotices();await saveFriendFeedSettings({...defaultFriendFeedSettings(),theme});
        const host=await render(React.createElement(FriendFeedApp));
        await click(host,'互动提醒，3 条未读');
        expect(host.querySelectorAll('.ff-inbox-item')).toHaveLength(3);
        expect(friendUserInbox(await readFriendFeed()).filter(r=>!r.notice.read)).toHaveLength(3);
        await click(host,'一起来聊0');
        expect(host.textContent).toContain('我的咖啡动态');
        expect(friendUserInbox(await readFriendFeed()).filter(r=>!r.notice.read)).toHaveLength(0);
        await click(host,'返回上一级');expect(host.querySelector('[aria-label="哔哔互动提醒"]')).not.toBeNull();
        expect(runImmediateFriendReplies).not.toHaveBeenCalled();expect(refreshFriendFeed).not.toHaveBeenCalled();
    }finally{visible.mockRestore();}
});
it('aggregates global replies into one clickable banner and opens the target after launching Bibi',async()=>{
    const visible=vi.spyOn(document,'visibilityState','get').mockReturnValue('visible');
    try{
        await seedUserNotices();const banner=await render(React.createElement(FriendFeedNotification));
        await vi.waitFor(()=>expect(banner.textContent).toContain('收到了 3 条新互动'));
        expect(banner.querySelectorAll('[aria-label="哔哔新互动提醒"]')).toHaveLength(1);
        expect(friendUserInbox(await readFriendFeed()).every(r=>r.notice.announced&&!r.notice.read)).toBe(true);
        await click(banner,'哔哔 · 新回复');expect(m.open).toHaveBeenCalledWith(AppID.FriendFeed);
        const host=await render(React.createElement(FriendFeedApp));
        expect(host.textContent).toContain('我的咖啡动态');expect(host.textContent).toContain('一起来聊0');
        expect(host.querySelector('[data-highlighted=true]')?.textContent).toContain('一起来聊');
        await click(host,'返回上一级');expect(host.querySelector('[aria-label="哔哔互动提醒"]')).not.toBeNull();
        await act(async()=>{requestFriendInbox();});expect(host.querySelector('[aria-label="哔哔互动提醒"]')).not.toBeNull();
        expect(runImmediateFriendReplies).not.toHaveBeenCalled();expect(refreshFriendFeed).not.toHaveBeenCalled();
    }finally{visible.mockRestore();}
});
it('shows setup once without calling a model, persists dismissal and reopens it from settings',async()=>{
    const clock=vi.spyOn(performance,'now').mockReturnValue(0);
    try{
    const host=await render(React.createElement(FriendFeedApp));
    expect(host.querySelector('[aria-label="哔哔入门引导"]')).not.toBeNull();
    expect(host.textContent).toContain('0/2 位参与角色');
    expect(runImmediateFriendReplies).not.toHaveBeenCalled();expect(refreshFriendFeed).not.toHaveBeenCalled();
    const confirm=host.querySelector('.ff-setup > button') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);expect(confirm.textContent).toContain('10s');
    await click(host,'请先阅读');expect((await readFriendFeed()).setupSeen).not.toBe(true);
    clock.mockReturnValue(10_000);
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,300));});
    await click(host,'知道了，开始逛');expect((await readFriendFeed()).setupSeen).toBe(true);
    expect(host.querySelector('[aria-label="哔哔入门引导"]')).toBeNull();
    await click(host,'哔哔设置');await click(host,'重新查看入门引导');
    expect(host.querySelector('[aria-label="哔哔入门引导"]')).not.toBeNull();
    expect((host.querySelector('.ff-setup > button') as HTMLButtonElement).disabled).toBe(true);
    }finally{clock.mockRestore();}
});
it('keeps API setup inside Bibi, discards incomplete custom drafts on back and targets the relevant preference section',async()=>{
    const host=await render(React.createElement(FriendFeedApp));
    await click(host,'选择 API');
    expect(host.querySelector('[aria-label="哔哔 API 配置"]')).not.toBeNull();
    await click(host,'单独填写配置');
    await vi.waitFor(()=>expect(host.querySelector('[data-api-field="base-url"] input')).not.toBeNull());
    const urlInput=host.querySelector('[data-api-field="base-url"] input') as HTMLInputElement;
    await act(async()=>{urlInput.focus(); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(urlInput),'value')!.set!.call(urlInput,'https://half.invalid/v1');urlInput.dispatchEvent(new Event('input',{bubbles:true}));});
    await click(host,'返回上一级');
    expect(await readFriendFeedApi()).toBeNull();
    expect(host.querySelector('[aria-label="哔哔入门引导"]')).not.toBeNull();
    await click(host,'调整朋友');
    expect(document.activeElement).toBe(host.querySelector('[data-setup-section="accounts"]'));
    await click(host,'取消');await click(host,'设置互动');
    expect(document.activeElement).toBe(host.querySelector('[data-setup-section="interaction"]'));
    expect(runImmediateFriendReplies).not.toHaveBeenCalled();expect(refreshFriendFeed).not.toHaveBeenCalled();
});
it('auto-saves an independent preset immediately and retains it when appearance settings change',async()=>{
    const host=await render(React.createElement(FriendFeedApp));
    await click(host,'选择 API');
    await act(async () => host.querySelector<HTMLButtonElement>('.api-preset-trigger')!.click());
    await click(host,'哔哔测试预设');
    expect(await readFriendFeedApi()).toMatchObject({model:'test-bibi',apiKey:'test-only',presetId:'bibi-test'});
    await click(host,'返回上一级');
    expect(host.textContent).toContain('已使用哔哔独立 API');
    await click(host,'哔哔设置');await click(host,'外观与阅读');await click(host,'保存设置');
    expect(await readFriendFeedApi()).toMatchObject({model:'test-bibi',presetId:'bibi-test'});
    expect(JSON.stringify(await readFriendFeed())).not.toContain('test-only');
});
it('selects, removes and publishes local photos without text, then finds the post in the media tab',async()=>{
    vi.stubGlobal('URL',class extends URL {static createObjectURL=vi.fn(()=> 'blob:preview');static revokeObjectURL=vi.fn();});
    const compression=vi.spyOn(imageFiles,'processImageToBlob').mockResolvedValue(new Blob(['photo'],{type:'image/jpeg'}));
    try {
        await saveFriendFeedSettings({...defaultFriendFeedSettings(),theme:'twitter'});
        const host=await render(React.createElement(FriendFeedApp));await click(host,'发布新动态');
        const input=host.querySelector('input[type=file]') as HTMLInputElement;
        Object.defineProperty(input,'files',{configurable:true,value:[new File(['one'],'one.jpg',{type:'image/jpeg'}),new File(['two'],'two.jpg',{type:'image/jpeg'})]});
        await act(async()=>{input.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(r=>setTimeout(r,20));});
        expect(host.querySelectorAll('.ff-compose-thumbnails img')).toHaveLength(2);
        await click(host,'移除配图 1');expect(host.querySelector('textarea')?.required).toBe(false);
        await click(host,'发布动态');
        await act(async()=>{await vi.waitFor(async()=>expect((await readFriendFeed()).posts).toHaveLength(1));});
        const state=await readFriendFeed();expect(state.posts[0].text).toBe('');expect(state.posts[0].images).toHaveLength(1);
        await click(host,'图片');expect(host.querySelectorAll('.ff-social-post')).toHaveLength(1);
        expect(runImmediateFriendReplies).not.toHaveBeenCalled();expect(refreshFriendFeed).not.toHaveBeenCalled();
    } finally {compression.mockRestore();}
});
it('opens ordered photo previews, changes images and handles local back before leaving the app',async()=>{
    HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};
    HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');};
    const images=['one','two'].map(id=>({url:`https://wx1.sinaimg.cn/large/${id}.jpg`,thumbnail:`https://wx1.sinaimg.cn/bmiddle/${id}.jpg`}));
    const host=await render(React.createElement(FriendFeedImages,{images}));
    const thumbnails=host.querySelectorAll('img');expect(thumbnails).toHaveLength(2);
    expect(thumbnails[0].getAttribute('loading')).toBe('lazy');expect(thumbnails[0].getAttribute('referrerpolicy')).toBe('no-referrer');
    await click(host,'查看配图 1，共 2 张');expect(host.querySelector('dialog[open] img')?.getAttribute('src')).toBe(images[0].url);
    await click(host,'下一张配图');expect(host.querySelector('dialog[open] img')?.getAttribute('src')).toBe(images[1].url);
    await act(async()=>{expect(handleLocalBack()).toBe(true);});expect(host.querySelector('dialog')).toBeNull();
    await act(async()=>{thumbnails[0].dispatchEvent(new Event('error'));});expect(host.textContent).toContain('图片暂时无法加载');
    expect(host.querySelector('img')?.getAttribute('src')).not.toContain('/weibo-image');
});
it('shares a post to the selected character, keeps the full snapshot and returns to the same detail without generating',async()=>{
    const circle=await saveFriendCircle({name:'分享预览',description:'',memberIds:m.chars.map(c=>c.id)});
    const id=await publishFriendPost(circle,'小雨','一条想分享的日常');
    const host=await render(React.createElement(FriendFeedApp));await click(host,'评论');await click(host,'分享给角色');
    expect(host.textContent).toContain('最近 10 条已保存的来源评论');await click(host,'小绿');await click(host,'发送到私聊');
    expect(host.textContent).toContain('已分享到 小绿 的私聊');
    const msg=(await DB.getMessagesByCharId(m.chars[1].id,true)).find(m=>m.type==='friend_feed_share_card');
    expect(msg?.metadata?.friendFeedShare.postId).toBe(id);expect(refreshFriendFeed).not.toHaveBeenCalled();expect(runImmediateFriendReplies).not.toHaveBeenCalled();
    await click(host,'完成');expect(host.querySelector('.ff-post-detail')).not.toBeNull();
});
it('shows the unified public feed in the embedded phone without choosing groups', async () => {
    const circleId = await saveFriendCircle({name: '另一个世界', description: '', memberIds: [m.chars[1].id]});
    await publishFriendPost(circleId, '小雨', '另一个圈的内容');
    const host = await render(React.createElement(FriendFeedApp, {embedded: true, initialCharacterId: m.chars[0].id}));
    expect(host.textContent).not.toContain('创建生活圈');
    expect(host.textContent).toContain('另一个圈的内容');
});
it('publishes as the user and requires confirmation before deleting a post', async () => {
    await saveFriendCircle({name: '客厅', description: '', memberIds: [m.chars[0].id]});
    const host = await render(React.createElement(FriendFeedApp));
    await click(host, '发布新动态');
    const textarea = host.querySelector('textarea')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '你好，朋友们');
        textarea.dispatchEvent(new Event('input', {bubbles: true}));
    });
    await click(host, '发布动态');
    expect((await readFriendFeed()).posts[0]).toMatchObject({authorId: 'user', authorName: '小雨', text: '你好，朋友们'});
    await click(host, '删除动态：你好，朋友们');
    expect((await readFriendFeed()).posts).toHaveLength(1);
    // 确认框挂在 body 上、不在 .friend-feed 里，好友圈的按钮重置吃不到它；确认键是红色危险档
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.closest('.friend-feed')).toBeNull();
    expect([...dialog.querySelectorAll('button')].find(b => b.textContent?.trim() === '删除')?.className).toContain('red');
    await confirmDialog(host, '删除');
    await vi.waitFor(async () => expect((await readFriendFeed()).posts).toHaveLength(0));
});
it('previews settings locally, discards cancelled edits and shares saved preferences with the embedded entry', async () => {
    await saveFriendCircle({name: '客厅', description: '', memberIds: [m.chars[0].id]});
    const desktop = await render(React.createElement(FriendFeedApp));
    const embedded = await render(React.createElement(FriendFeedApp, {embedded: true, initialCharacterId: m.chars[0].id}));
    await click(desktop, '哔哔设置');await click(desktop, '外观与阅读');
    expect(desktop.textContent).toContain('微信朋友圈');
    expect(desktop.textContent).toContain('Ins 风格');
    expect(desktop.textContent).toContain('蓝墨杂志');
    expect(desktop.textContent).toContain('微博风格');
    expect(desktop.textContent).toContain('推特风格');
    await act(async () => {(desktop.querySelector('input[value=insta]') as HTMLInputElement).click();});
    expect(desktop.querySelector('.friend-feed')?.getAttribute('data-theme')).toBe('insta');
    expect(embedded.querySelector('.friend-feed')?.getAttribute('data-theme')).toBe('island');
    await act(async () => {(desktop.querySelector('input[value=timeline]') as HTMLInputElement).click();});
    expect(desktop.querySelector('.friend-feed')?.getAttribute('data-layout')).toBe('timeline');
    expect(embedded.querySelector('.friend-feed')?.getAttribute('data-layout')).toBe('paper');
    await click(desktop, '取消');
    expect(desktop.querySelector('.friend-feed')?.getAttribute('data-layout')).toBe('paper');
    expect(desktop.querySelector('.friend-feed')?.getAttribute('data-theme')).toBe('moments');
    await click(desktop, '外观与阅读');
    await act(async () => {(desktop.querySelector('input[value=moments]') as HTMLInputElement).click();});
    await act(async () => {(desktop.querySelector('input[value=compact]') as HTMLInputElement).click();});
    await click(desktop, '保存设置');
    await settle(embedded);
    expect(embedded.querySelector('.friend-feed')?.getAttribute('data-layout')).toBe('compact');
    expect(embedded.querySelector('.friend-feed')?.getAttribute('data-theme')).toBe('island');
    expect((await readFriendFeed()).settings?.theme).toBe('moments');
    await click(embedded, '哔哔设置');await click(embedded, '外观与阅读');
    expect(embedded.querySelector('input[name=feed-theme]')).toBeNull();
    await click(embedded, '取消');await click(embedded, '更多设置');await click(embedded, '恢复默认设置');await click(embedded, '确认恢复默认设置');
    await click(embedded, '保存设置');
    expect((await readFriendFeed()).settings?.theme).toBe('moments');
    expect(desktop.querySelector('.friend-feed')?.getAttribute('data-theme')).toBe('moments');
    await click(desktop, '更多设置'); await click(desktop, '恢复默认设置'); await click(desktop, '确认恢复默认设置'); await click(desktop, '保存设置');
    await settle(embedded);
    expect((await readFriendFeed()).settings?.layout).toBe('paper');
    expect(embedded.querySelector('.friend-feed')?.getAttribute('data-layout')).toBe('paper');
    expect(embedded.querySelector('.friend-feed')?.getAttribute('data-theme')).toBe('island');
});
it.each(['weibo','twitter'] as const)('keeps %s media, legacy posts, real-content settings and back navigation functional',async(theme)=>{
    const circleId=await saveFriendCircle({name:'客厅',description:'',memberIds:[m.chars[0].id]});
    await publishFriendPost(circleId,'小雨','本地文字日常');
    await saveFriendFeedSettings({...defaultFriendFeedSettings(),theme});
    await mutateFriendFeed(feed=>{feed.weiboBindings=[{ownerId:m.chars[0].id,uid:'123456',enabled:true,generation:'legacy',since:0}];const time=Date.now()-10000;feed.posts.push({id:'social-photo',circleId,authorId:m.chars[0].id,authorName:'小白',text:'配图日常',createdAt:time,audienceIds:[m.chars[0].id],comments:[],synced:true,
        source:{platform:'weibo',accountId:'123456',externalId:'111111',url:'https://weibo.com/123456/111111',author:'现实账号',text:'配图日常',publishedAt:time,fetchedAt:time,truncated:false,
            images:Array.from({length:5},(_,i)=>({url:`https://wx1.sinaimg.cn/large/${i}.jpg`,thumbnail:`https://wx1.sinaimg.cn/bmiddle/${i}.jpg`}))}});});
    const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
    const host=await render(React.createElement(FriendFeedApp));
    expect(host.querySelectorAll('.ff-social-post')).toHaveLength(2);
    await click(host,'图片');
    expect(host.querySelectorAll('.ff-social-post')).toHaveLength(1);expect(host.textContent).not.toContain('本地文字日常');
    expect(host.querySelectorAll('.ff-photo-grid button')).toHaveLength(theme==='twitter'?4:5);
    await click(host,'查看小白的主页');expect(host.querySelector('.ff-social-profile')?.textContent).toContain('小白');
    await click(host,'主页设置');expect(host.textContent).toContain('真实内容与阅读权限');
    expect(host.textContent).not.toContain('连接微博');
    expect(host.querySelector('[aria-label="真实内容设置"]')).not.toBeNull();
    await act(async()=>{expect(handleLocalBack()).toBe(true);});expect(host.querySelector('.ff-social-profile')).not.toBeNull();
    await act(async()=>{expect(handleLocalBack()).toBe(true);});expect(host.querySelectorAll('.ff-social-post')).toHaveLength(2);
    await click(host,'发布新动态');expect(host.querySelector('textarea')).not.toBeNull();await click(host,'取消');
    expect(fetcher).not.toHaveBeenCalled();
});
it('always starts immediate replies and retains their saved comment when the API fails', async () => {
    vi.mocked(runImmediateFriendReplies).mockRejectedValue(new Error('评论已保存，接话失败，可重试'));
    await saveFriendFeedSettings({...defaultFriendFeedSettings(), replyMode: 'immediate'});
    const circleId = await saveFriendCircle({name: '客厅', description: '', memberIds: [m.chars[0].id]});
    await publishFriendPost(circleId, '小雨', '咖啡好了');
    const host = await render(React.createElement(FriendFeedApp));
    await click(host, '评论');
    await click(host, '写评论');
    expect(host.textContent).toContain('立即调用一次 API');
    await act(async () => {
        const textarea = host.querySelector('textarea')!;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '一起喝呀');
        textarea.dispatchEvent(new Event('input', {bubbles: true}));
    });
    await click(host, '发表评论');
    expect(runImmediateFriendReplies).toHaveBeenCalledTimes(1);
    expect((await readFriendFeed()).posts[0].comments.map(c => c.text)).toEqual(['一起喝呀']);
    expect(host.querySelector('form')).toBeNull();
    expect(host.textContent).toContain('评论已保存');
    expect(host.textContent).not.toContain('现在接话');
    expect(host.textContent).not.toContain('搭主 API 便车');
    await click(host,'返回上一级');
    await click(host, '哔哔设置');
    await click(host,'互动方式');expect(host.textContent).toContain('立即调用一次对话 API'); expect(host.textContent).toContain('让路人也来串场');
});

it('hides paid import controls while keeping imported sources readable and old keys removable', async () => {
    const circleId = await saveFriendCircle({name: '客厅', description: '', memberIds: [m.chars[0].id]});
    await importFriendSource(circleId, {platform: 'x', externalId: '1808168603721650364',
        url: 'https://x.com/i/status/1808168603721650364', author: '外部作者', text: '真实咖啡帖子', fetchedAt: Date.now(), truncated: false});
    saveTikHubKey('test-only-key'); const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    const host = await render(React.createElement(FriendFeedApp));
    await click(host, '朋友动态');
    expect(host.textContent).toContain('真实咖啡帖子'); expect(host.textContent).not.toContain('粘贴链接导入');
    await click(host, '哔哔设置');
    await click(host, '更多设置');
    expect(host.querySelector('input[type=password]')).toBeNull();
    expect(host.textContent).not.toContain('注册 TikHub');
    await click(host, '移除旧 Key'); expect(readTikHubKey()).toBe('test-only-key');
    await click(host, '确认移除旧 Key'); expect(readTikHubKey()).toBe('');
    expect(fetcher).not.toHaveBeenCalled(); expect((await readFriendFeed()).posts).toHaveLength(1);
});
it('keeps previously synced Weibo and local posts chronological and readable in profiles',async()=>{
    const circleId=await saveFriendCircle({name:'客厅',description:'',memberIds:[m.chars[0].id]});
    await publishFriendPost(circleId,'小雨','本地新日常');
    await mutateFriendFeed(feed=>{feed.weiboBindings=[{ownerId:m.chars[0].id,uid:'123456',enabled:true,generation:'legacy',since:0}];const time=Date.now()-10000;feed.posts.push({id:'synced-preview',circleId,authorId:m.chars[0].id,authorName:'小白',
        text:'微博里的咖啡',createdAt:time,audienceIds:[m.chars[0].id],comments:[],synced:true,
        source:{platform:'weibo',accountId:'123456',externalId:'111111',url:'https://weibo.com/123456/111111',author:'现实账号',text:'微博里的咖啡',publishedAt:time,fetchedAt:Date.now(),truncated:false}});});
    const host=await render(React.createElement(FriendFeedApp));
    expect([...host.querySelectorAll('.ff-classic-text')].map(p=>p.textContent)).toEqual(['本地新日常','微博里的咖啡']);
    expect(host.querySelector('.ff-classic-post.is-real .friend-feed-source-hint')?.textContent).toContain('来自真实微博');
    await click(host,'小白');expect(host.textContent).toContain('微博里的咖啡');expect(host.textContent).not.toContain('本地新日常');
    await click(host,'主页设置');expect(host.textContent).toContain('真实内容与阅读权限');expect(host.querySelector('[aria-label="微博主页绑定对象"]')).toBeNull();
    await act(async()=>{expect(handleLocalBack()).toBe(true);});
    await act(async()=>{expect(handleLocalBack()).toBe(true);});expect(host.textContent).toContain('本地新日常');
    await click(host,'我的主页');expect(host.textContent).toContain('本地新日常');expect(host.textContent).not.toContain('微博里的咖啡');
});

it.each(['island','moments','insta','journal','weibo','twitter'] as const)('hides real originals reversibly in %s while retaining local reposts and AI permissions',async(theme)=>{
    const circleId=await saveFriendCircle({name:'旧圈',description:'',memberIds:m.chars.map(c=>c.id),realContentEnabled:true});
    await saveFriendFeedSettings({...defaultFriendFeedSettings(),theme,realContentEnabled:true});
    await mutateFriendFeed(feed=>{feed.weiboBindings=[{ownerId:m.chars[0].id,uid:'123456',enabled:true,generation:'legacy',since:0}];const source={platform:'weibo' as const,accountId:'123456',externalId:'111111',url:'https://weibo.com/123456/111111',author:'原作者',text:'原文',publishedAt:Date.now(),fetchedAt:Date.now(),truncated:false};
        feed.posts.push({id:'original',circleId,authorId:m.chars[0].id,authorName:'小白',text:'同步的原帖',createdAt:Date.now(),audienceIds:m.chars.map(c=>c.id),comments:[],synced:true,source},
            {id:'repost',circleId,authorId:m.chars[1].id,authorName:'小绿',text:'自己的转发感想',createdAt:Date.now(),audienceIds:m.chars.map(c=>c.id),comments:[],source});});
    const host=await render(React.createElement(FriendFeedApp));
    expect(host.textContent).toContain('同步的原帖');
    const toggleReal=async()=>{await click(host,'哔哔设置');await click(host,'真实内容');await act(async()=>{(Array.from(host.querySelectorAll('label')).find(l=>l.textContent?.startsWith('隐藏真实来源原帖'))!.querySelector('input') as HTMLInputElement).click();await new Promise(r=>setTimeout(r,30));});await click(host,'返回上一级');await click(host,'返回上一级');};
    expect(host.querySelector('[aria-label="更多动态选项"]')).toBeNull();
    await toggleReal();expect(host.textContent).not.toContain('同步的原帖');expect(host.textContent).toContain('自己的转发感想');
    const feed=await readFriendFeed();expect(feed.posts).toHaveLength(2);expect(feed.settings?.realContentEnabled).toBe(true);
    await toggleReal();expect(host.textContent).toContain('同步的原帖');
});
it('saves three aliases and per-character refresh weights without a model request',async()=>{
    const host=await render(React.createElement(FriendFeedApp));await click(host,'哔哔设置');await click(host,'角色与小号');
    for(let i=0;i<3;i++)await click(host,'添加小号');
    const add=[...host.querySelectorAll('button')].find(b=>b.textContent?.includes('添加小号'))!;expect(add.disabled).toBe(true);
    await click(host,'保存设置');await click(host,'角色与内容权重');
    const weight=host.querySelector('input[aria-label="小白的抽取权重"]')!;
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(weight,'0');weight.dispatchEvent(new Event('input',{bubbles:true}));});
    await click(host,'保存设置');const feed=await readFriendFeed();
    expect(feed.settings?.identities[m.chars[0].id].accounts).toHaveLength(3);expect(feed.settings?.characterWeights[m.chars[0].id]).toBe(0);
});

it.each(['island','moments','insta','journal','weibo','twitter'] as const)('navigates through my following in %s and refreshes only when home is reselected',async(theme)=>{
    await saveFriendFeedSettings({...defaultFriendFeedSettings(),theme});
    const host=await render(React.createElement(FriendFeedApp));
    expect(host.querySelector('[aria-label="选择角色主页"]')).toBeNull();expect(host.querySelector('.ff-home-tools')).toBeNull();
    await click(host,'我的主页');await click(host,'我的关注');
    const directory=host.querySelector('[aria-label="关注的角色"]')!;
    for(const char of m.chars)expect(directory.textContent).toContain(char.name);
    expect(host.querySelector('[aria-label="真实微博关注"]')).toBeNull();
    await click(host,'小白');expect(host.querySelector('.ff-classic-profile,.ff-social-profile')?.textContent).toContain('小白');
    await act(async()=>{expect(handleLocalBack()).toBe(true);});expect(host.querySelector('.ff-following-directory')).not.toBeNull();
    await act(async()=>{expect(handleLocalBack()).toBe(true);});expect(host.querySelector('.ff-classic-profile,.ff-social-profile')?.textContent).toContain('小雨');
    await click(host,'朋友动态');expect(refreshFriendFeed).not.toHaveBeenCalled();
    await click(host,'朋友动态');expect(refreshFriendFeed).toHaveBeenCalledTimes(1);
});

it('refreshes on a released top pull, ignoring short, horizontal, cancelled and scrolled gestures',async()=>{
    const host=await render(React.createElement(FriendFeedApp)), scroll=host.querySelector('.friend-feed-scroll') as HTMLDivElement;
    const touch=(type:string,x:number,y:number)=>{const e=new Event(type,{bubbles:true,cancelable:true});Object.defineProperty(e,'touches',{value:[{clientX:x,clientY:y}]});scroll.dispatchEvent(e);};
    const gesture=async(x:number,y:number,end='touchend')=>{await act(async()=>{touch('touchstart',0,0);touch('touchmove',x,y);touch(end,x,y);await new Promise(r=>setTimeout(r,20));});};
    await gesture(0,40);await gesture(160,100);await gesture(0,120,'touchcancel');scroll.scrollTop=10;await gesture(0,120);
    scroll.scrollTop=0;await act(async()=>{touch('touchstart',0,0);touch('touchmove',0,120);touch('touchmove',0,2);touch('touchend',0,2);});
    expect(refreshFriendFeed).not.toHaveBeenCalled();scroll.scrollTop=0;
    await gesture(0,120);expect(refreshFriendFeed).toHaveBeenCalledTimes(1);
    await click(host,'我的主页');await gesture(0,120);expect(refreshFriendFeed).toHaveBeenCalledTimes(1);
});

it('ignores repeated home taps during refresh and respects another entry refresh lease',async()=>{
    let finish!:(result:{message:string;warnings:string[]})=>void;
    vi.mocked(refreshFriendFeed).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const host=await render(React.createElement(FriendFeedApp));await click(host,'朋友动态');await click(host,'朋友动态');
    expect(refreshFriendFeed).toHaveBeenCalledTimes(1);
    await act(async()=>{finish({message:'刷新完成',warnings:[]});});
    await act(async()=>{await mutateFriendFeed(feed=>{feed.refreshLease={id:'another-window',until:Date.now()+60000};});await new Promise(r=>setTimeout(r,20));});
    await click(host,'朋友动态');expect(refreshFriendFeed).toHaveBeenCalledTimes(1);
});


it.each(['island','moments','insta','journal','weibo','twitter'] as const)('opens local and real posts into full comment threads in %s without generating on navigation',async(theme)=>{
    const circle=await saveFriendCircle({name:'旧圈',description:'',memberIds:m.chars.map(c=>c.id)});
    await publishFriendPost(circle,'小雨','本地帖子');
    await importFriendSource(circle,{platform:'weibo',accountId:'123456',externalId:'111111',url:'https://weibo.com/123456/111111',author:'外部作者',text:'真实帖子',fetchedAt:Date.now(),publishedAt:Date.now(),truncated:false});
    await mutateFriendFeed(feed=>{
        const real=feed.posts.find(p=>p.source)!;
        real.weiboComments={rows:[{id:'777777',authorId:'654321',authorName:'真实网友',text:'原站上的原话',createdAt:Date.now()}],cursor:null,fetchedAt:Date.now()};
        real.comments.push({id:'local-reply',authorId:m.chars[0].id,authorName:'小白',text:'本地的接话',createdAt:Date.now(),sourceReply:{id:'777777',authorName:'真实网友',text:'原站上的原话'}});
    });
    await saveFriendFeedSettings({...defaultFriendFeedSettings(),theme});
    const host=await render(React.createElement(FriendFeedApp));
    for(const text of ['本地帖子','真实帖子']) {
        const post=host.querySelector(`article[aria-label="查看动态评论区：${text}"]`)!;
        await act(async()=>{post.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));});
        expect(host.querySelector('[aria-label="动态评论区"]')).not.toBeNull();expect(host.querySelector('.ff-detail-original')?.textContent).toContain(text);
        if(text==='真实帖子'){
            const original=host.querySelector('[aria-label="已保存的微博原评论"]')!, local=host.querySelector('[aria-label="动态评论区"]')!;
            expect(original.textContent).toContain('原站上的原话');expect(original.textContent).not.toContain('本地的接话');
            expect(local.textContent).toContain('本地的接话');expect(local.querySelector('.ff-source-reply')?.textContent).toContain('真实网友');
            expect(original.textContent).toContain('仅展示此前保存的内容');expect(original.querySelector('button[aria-label^="刷新"]')).toBeNull();
        }
        expect(refreshFriendFeed).not.toHaveBeenCalled();
        await click(host,'写评论');expect(host.querySelector('textarea')).not.toBeNull();await click(host,'取消');
        expect(host.querySelector('.ff-post-detail')).not.toBeNull();await click(host,'返回上一级');
    }
    await click(host,theme==='twitter'?'回复':'评论');await click(host,'刷新评论区');expect(refreshFriendFeed).toHaveBeenCalledTimes(1);
    expect(vi.mocked(refreshFriendFeed).mock.calls[0][5]).toBeTruthy();
});

it.each(['island','moments','insta','journal','weibo','twitter'] as const)('edits and deletes a character comment from %s discussion without a generation call',async theme=>{
    const circle=await saveFriendCircle({name:'预览',description:'',memberIds:m.chars.map(c=>c.id)});
    const postId=await publishFriendPost(circle,'小雨','讨论电影');
    await mutateFriendFeed(feed=>{feed.setupSeen=true;feed.posts[0].comments=[{id:'editable',authorId:m.chars[0].id,authorName:'小白',text:'原来的评论',createdAt:1}];});
    await saveFriendFeedSettings({...defaultFriendFeedSettings(),theme});
    const host=await render(React.createElement(FriendFeedApp));
    await act(async()=>requestFriendInbox({postId,commentId:'editable'}));await settle(host);
    vi.mocked(runImmediateFriendReplies).mockClear();
    await click(host,'编辑小白的评论');
    const input=host.querySelector('textarea')!;expect(input.value).toBe('原来的评论');expect(input.maxLength).toBe(2000);
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(input,'修改后的评论');input.dispatchEvent(new Event('input',{bubbles:true}));});
    await click(host,'保存修改');expect(host.querySelector('.ff-post-detail')?.textContent).toContain('修改后的评论');
    await click(host,'删除小白的评论');await confirmDialog(host,'取消');expect((await readFriendFeed()).posts[0].comments).toHaveLength(1);
    await click(host,'删除小白的评论');await confirmDialog(host,'删除');await vi.waitFor(async()=>expect((await readFriendFeed()).posts[0].comments).toHaveLength(0));
    expect(host.querySelector('.ff-post-detail')).not.toBeNull();expect(runImmediateFriendReplies).not.toHaveBeenCalled();
});
