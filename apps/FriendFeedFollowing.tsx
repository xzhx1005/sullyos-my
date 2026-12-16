import React from 'react';
import {CaretRight} from '@phosphor-icons/react';
import type {CharacterGroup,CharacterProfile,UserProfile} from '../types';
import {FriendFeedGroupedList} from './FriendFeedGroupedList';
import type {FriendFeedState} from '../utils/friendFeed';
import {activeFriendAccounts,friendAccountName,friendAccountRef} from '../utils/friendFeedGraph';
import FriendFeedAvatar from './FriendFeedAvatar';

export default function FriendFeedFollowing({characters, groups=[], onProfile,feed,user,onManage,accountId='main'}: {
    feed:FriendFeedState;user:UserProfile;onManage:()=>void;
    accountId?:string;
    characters:CharacterProfile[];groups?:CharacterGroup[];onProfile:(id:string)=>void;
}) {
    const source=friendAccountRef(feed,{authorId:'user',accountId});
    const accounts=activeFriendAccounts(feed,characters).filter(a=>source&&feed.accountGraph?.follows[source.id]?.includes(a.id));
    const characterMap=new Map(characters.map(c=>[c.id,c]));
    return <div className="ff-following-directory">
        <section aria-label="关注的角色"><header><h2>账号 <small>{accounts.length}</small></h2><button className="ff-setting-link" onClick={onManage}>管理关注与身份</button></header>
            {!accounts.length&&<p>还没有关注的账号，可以在关系设置里添加。</p>}
            {!!accounts.length&&<FriendFeedGroupedList items={accounts.map(a=>({...a,groupId:characterMap.get(a.ownerId)?.groupId,searchText:`${friendAccountName(feed,a,characters,user.name)} ${characterMap.get(a.ownerId)?.name??''}`}))} groups={groups} label="关注账号" searchLabel="搜索关注账号" renderItem={account=>{const name=friendAccountName(feed,account,characters,user.name);return <button className="ff-following-person" key={account.id} onClick={()=>onProfile(account.id)}>
                <FriendFeedAvatar name={name} avatar={account.accountId==='main'?characters.find(c=>c.id===account.ownerId)?.avatar:undefined}/><span><strong>{name}</strong><small>查看这个账号的主页</small></span><CaretRight size={16}/>
            </button>;}}/>}
        </section>
    </div>;
}
