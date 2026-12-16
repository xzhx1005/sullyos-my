import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {OSPreviewProvider} from '../../context/OSContext';
import DateApp from '../../apps/DateApp';
import DecorationDraftEditor from '../../components/chat/DecorationDraftEditor';
import {DB} from '../../utils/db';
import {appShortcutLaunch} from '../../utils/appShortcutLaunch';
import {makeWorkshopPreset} from '../../utils/decorationWorkshop';
import {AppID, type CharacterProfile} from '../../types';

const char = {id:'qa-community-history',name:'示例角色',avatar:'',systemPrompt:''} as CharacterProfile;
function App() {
 const [surface,setSurface]=useState('date'); const [ready,setReady]=useState(false); const [notice,setNotice]=useState('仅使用本地示例数据');
 const os = {theme:{},apiConfig:{},characters:[char],characterGroups:[],groups:[],activeCharacterId:char.id,setActiveCharacterId:()=>{},userProfile:{name:'测试用户'},virtualTime:{hours:10,minutes:0},registerBackHandler:()=>()=>{},addToast:setNotice,updateCharacter:()=>{},updateUserProfile:()=>{},closeApp:()=>setSurface('date'),openApp:()=>{},consumeDateAutoStart:()=>{}} as any;
 const showHistory=async()=>{
  if(!ready){ for(let i=0;i<530;i++)await DB.saveMessage({charId:char.id,role:i%2?'user':'assistant',type:'text',content:`原始记录 ${i+1} [括号原文]`,timestamp:new Date(2025,0,i+1,10).getTime(),metadata:{source:'date',dateEncounterId:`qa-${i}`}});setReady(true); }
  appShortcutLaunch.request({appId:AppID.Date,entryId:'history',characterId:char.id});setSurface('date');
 };
 return <OSPreviewProvider value={os}><nav className="qa-nav"><button onClick={()=>void showHistory()}>530 条见面</button><button onClick={()=>setSurface('story')}>剧情制作器</button></nav><div className="qa-phone">
  {surface==='date'&&<DateApp/>}
  {surface==='story'&&<DecorationDraftEditor preset={makeWorkshopPreset('story')} origin={{kind:'self'} as any} theme={{} as any} sources={[]} maker="story" onOpenWorkshop={()=>{}} onClose={()=>setSurface('date')} onSaved={()=>setNotice('已保存预设')}/>}
 </div><output style={{position:'fixed',bottom:0,right:0,fontSize:10,pointerEvents:'none'}}>{notice}</output></OSPreviewProvider>;
}
createRoot(document.getElementById('root')!).render(<App/>);
