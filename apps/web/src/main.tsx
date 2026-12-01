import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import Room from './Room';
import {createRoom, joinRoom, recoverRoom, getSession, formatError, serviceConfigured} from './client';
import type { Language, Session } from './client';
import './home.css';

type Bilingual = [string,string];
const asset = (file:string) => import.meta.env.BASE_URL + file;
const glyphs:Record<string,ReactNode> = {
  table:<><ellipse cx="12" cy="12" rx="8.3" ry="5"/><path d="M7 4.5h2m6 0h2M7 19.5h2m6 0h2"/></>,
  book:<><path d="M12 5.5c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1v-14c-3-1-6-1-9 1Zm0 0v14"/></>,
  globe:<><circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/></>,
  key:<><circle cx="8" cy="9" r="4.5"/><path d="m11 12 8 8 2-2-2-2 1.5-1.5L18 12"/></>,
  door:<><path d="M4 20h15M8 20V5l8-2v17M16 5h4v15m-8-7h1"/></>,
  plus:<path d="M12 5v14M5 12h14"/>,
  users:<><circle cx="9" cy="8" r="3"/><path d="M3 19c0-4 2-6 6-6s6 2 6 6m0-14c5 0 5 7 0 7m2 2c3 0 4 2 4 5"/></>,
  card:<><rect x="7" y="4" width="13" height="16" rx="1.5"/><path d="m4 17-2-1L5 3m8 5 3 4-3 4-3-4Z"/></>,
  user:<><circle cx="12" cy="8" r="3.3"/><path d="M5 20c0-4 2-7 7-7s7 3 7 7"/></>,
  open:<><path d="M9 6h9v9M18 6 6 18"/></>,
  close:<path d="m6 6 12 12M18 6 6 18"/>,
  arrow:<path d="m9 5 7 7-7 7"/>,
  shield:<><path d="m12 3 8 3v5c0 5-4 8-8 10-4-2-8-5-8-10V6Z"/><path d="m8 12 3 3 5-6"/></>
};
function Icon({name,size=18}:{name:string;size?:number}) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">{glyphs[name]}</svg>;
}
function Beacon() {
  return <svg className="beacon" aria-hidden="true" width="42" height="46" viewBox="0 0 48 52" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" strokeLinecap="round"><path d="m24 2 1.5 3M17 11l7-7 7 7M16 12h16m-14 3h12l-1.5 9h-9zm4 1v7m4-7v7M15 26h18m-12 2-2.5 14h11L27 28m-9 14-4 4h20l-4-4M10 49h28M13.5 17l-6-2m5 7-7 .5m28-5.5 6-2m-5 7 7 .5"/><circle cx="24" cy="35" r="1"/></svg>;
}
const guides = [
  {image:'handbook', title:['开局指南','Getting started'], sub:['从邀请朋友到开始第一轮','From invitations to the first round'], steps:[
    ['主持人创建房间，复制邀请链接给朋友。每位玩家用自己的设备输入昵称入座。','The host creates a room and shares its invite link. Each player opens it on their own device and chooses a nickname.'],
    ['5–15 名玩家到齐后，各自点击准备。主持人确认座次，并为每人准备一张自定义角色卡。','When 5–15 players have joined, everyone marks themselves ready. The host checks the seating order and prepares one custom role card per player.'],
    ['发牌后，主持人填写当前阶段、开始讨论或发起表决。结局由主持人按自带剧本宣布。','After dealing, the host sets the current phase, opens discussion or calls a vote. The host declares the outcome according to the group’s script.']
  ]},
  {image:'deck', title:['主持人手册','Host handbook'], sub:['编写角色、秘密发牌与主持表决','Write role cards, deal and run a vote'], steps:[
    ['在主持面板填写角色卡的名称与说明，可指定每个席位，也可以洗牌后随机发放。','In the host panel, enter each card’s title and description. Assign cards to seats or shuffle them before dealing.'],
    ['信息卡和私密提问可单独发给一名玩家。需要更正状态时，填写理由以便主持人核对。','Send information cards and private prompts to individual players. Record a reason when correcting a player’s public status.'],
    ['表决期间每名玩家可更新自己的选择，封票后公布赞成和反对总数。按剧本记录结果，再开启下个阶段。','Each player can change their choice while a poll is open. Closing it publishes yes and no totals. Apply the result according to your script before advancing.']
  ]},
  {image:'letter', title:['玩家手册','Player handbook'], sub:['查看身份、私聊与找回席位','Private cards, messages and seat recovery'], steps:[
    ['准备后等待主持人发牌。在卡牌页单独查看自己的身份，查看后可立即遮挡。','After marking yourself ready, wait for the deal. Open your own role in Cards and cover it again when you are done.'],
    ['选择公共频道与全桌交流，或选中具体收件人私聊。只有聊天双方可以看到该段私聊。','Use the public channel to address the table. Choose a specific recipient for a private message visible only to the two participants.'],
    ['刷新会返回原席位。如需换设备，请私下保存席位恢复密钥，在新设备的加入入口选择“找回席位”。','Refreshing restores your seat. To move devices, privately save your recovery key and use “Recover seat” in the join form on the new device.']
  ]}
];
const hashRoom = () => /^#\/room\/([A-Z0-9]{4,10})\/?$/i.exec(location.hash)?.[1]?.toUpperCase() || '';
function getLocal(key:string) {try{return localStorage.getItem(key)||'';}catch{return '';}}
function setLocal(key:string,value:string) {try{localStorage.setItem(key,value);}catch{/* Preferences are optional. */}}
function App() {
  const [lang,setLang]=useState<Language>(()=>getLocal('dusk.language')==='en'?'en':'zh');
  const [code,setCode]=useState(hashRoom);
  const [sessionTick,setSessionTick]=useState(0);
  const [tab,setTab]=useState<'create'|'join'>(()=>hashRoom()?'join':'create');
  const [recover,setRecover]=useState(false),[name,setName]=useState(''),[entryCode,setEntryCode]=useState(hashRoom),[secret,setSecret]=useState('');
  const [loading,setLoading]=useState(false),[error,setError]=useState<unknown>(),[guide,setGuide]=useState<number|null>(null);
  const dialog=useRef<HTMLDialogElement>(null);
  const index=lang==='zh'?0:1;
  const t=(zh:string,en:string)=>index===0?zh:en;
  const translate=(value:Bilingual|string[])=>value[index];
  useEffect(()=>{const sync=()=>{const c=hashRoom();setCode(c); if(c){setTab('join');setEntryCode(c);}setError(undefined);};window.addEventListener('hashchange',sync);return()=>window.removeEventListener('hashchange',sync);},[]);
  useEffect(()=>{setLocal('dusk.language',lang);document.documentElement.lang=lang==='zh'?'zh-CN':'en';document.title=t('暮港议事厅 · Dusk Harbor','Dusk Harbor · Private game table');},[lang]);
  useEffect(()=>{if(guide!==null && !dialog.current?.open)dialog.current?.showModal(); else if(guide===null)dialog.current?.close();},[guide]);
  function toggleLanguage(){setLang(lang==='zh'?'en':'zh');}
  function enter(s:Session){setLocal('dusk.lastRoom',s.code); setCode(s.code);setSecret('');setSessionTick(x=>x+1);location.hash='/room/'+s.code;}
  function leave(){location.hash='/';setCode('');setRecover(false);setError(undefined);window.scrollTo(0,0);}
  function choose(next:'create'|'join'){if(loading)return;setTab(next);setRecover(false);setSecret('');setError(undefined);}
  async function submit(e:FormEvent){e.preventDefault();if(loading)return;setError(undefined);setLoading(true);try{
    const existing=tab==='join' && !recover ? getSession(entryCode.trim().toUpperCase()) : null;
    enter(existing || (recover?await recoverRoom(entryCode,secret):tab==='join'?await joinRoom(entryCode,name):await createRoom(name)));
  }catch(err){setError(err);}finally{setLoading(false);}}
  const session=code && getSession(code);const last=getLocal('dusk.lastRoom');const lastSeat=last && getSession(last);
  if(session)return <Room key={code+sessionTick} code={code} lang={lang} onLeave={leave} onLanguageChange={toggleLanguage}/>;
  return <div className="dh">
    <header className="dh-top"><div className="dh-topinner">
      <a href="#/" className="dh-brand" onClick={leave}><Beacon/><span><b>{t('暮港议事厅','Dusk Harbor')}</b><small>{t('DUSK HARBOR','暮 港 议 事 厅')}</small></span></a>
      <div className="dh-nav"><button className="current" onClick={()=>{leave();window.scrollTo({top:0,behavior:'smooth'});}}><Icon name="table"/>{t('房间大厅','Lobby')}</button><button onClick={()=>setGuide(0)}><Icon name="book"/>{t('玩法手册','Handbook')}</button></div>
      <button className="dh-lang" aria-label={t('Switch to English','切换到中文')} onClick={toggleLanguage}><Icon name="globe" size={16}/>{t('English','中文')}</button>
    </div></header>
    <main className="dh-main">
      <div className="dh-grid">
        <section className="dh-hero" style={{backgroundImage:'url("'+asset('art/harbor.webp')+'")'}}>
          <div className="dh-plate"/><div className="dh-herotext">
            <div className="dh-hero-mark"><span/>{t('DUSK HARBOR','暮 港 议 事 厅')}</div>
            <h1>{t('暮港议事厅','Dusk Harbor')}</h1>
            <p>{t('带上你的剧本，与朋友共赴一场推理之夜。','Bring your own script and gather your friends for a night of deduction.')}</p>
            <div className="dh-facts"><span><Icon name="users" size={17}/>{t('5–15 名玩家','5–15 players')}</span><i/><span><Icon name="key" size={17}/>{t('1 名主持人','1 host')}</span></div>
          </div>
        </section>
        <section className="dh-entry" aria-labelledby="entry-title"><div className="entry-heading"><span className="entry-icon"><Icon name="door" size={24}/></span><h2 id="entry-title">{t('房间入口','Enter a room')}</h2></div>
          <div className="dh-tabs" aria-label={t('房间操作','Room action')}><button aria-pressed={tab==='create'} disabled={loading} onClick={()=>choose('create')}>{t('创建房间','Create room')}</button><button aria-pressed={tab==='join'} disabled={loading} onClick={()=>choose('join')}>{t('加入房间','Join room')}</button></div>
          <p className="dh-mode-desc">{recover?t('使用私人恢复密钥，在本设备接回原席位。','Move an existing seat to this device with its private recovery key.'):tab==='create'?t('以主持人身份开桌，邀请朋友入席。','Host a private table and invite friends to take a seat.'):t('输入朋友分享的房间码，加入同一张桌。','Enter the code your host shared to take a seat.')}</p>
          <form onSubmit={submit}>
            {tab==='join'&&<label>{t('房间码','Room code')}<div className="dh-input"><Icon name="key" size={16}/><input value={entryCode} autoCapitalize="characters" spellCheck={false} maxLength={6} minLength={6} required placeholder={t('6 位房间码','6-character code')} onChange={e=>setEntryCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g,''))}/></div></label>}
            {!recover?<label>{t('你的昵称','Your nickname')}<div className="dh-input"><Icon name="user" size={17}/><input autoComplete="nickname" required maxLength={24} pattern=".*\S.*" value={name} onChange={e=>setName(e.target.value)} placeholder={t('输入桌上使用的名字','Name at the table')}/></div></label>:<label>{t('席位恢复密钥','Seat recovery key')}<div className="dh-input"><Icon name="shield" size={16}/><input type="password" autoComplete="off" required value={secret} onChange={e=>setSecret(e.target.value)} placeholder={t('粘贴你的私人密钥','Paste your private key')}/></div></label>}
            {error!=null&&<p className="dh-error" role="alert">{formatError(error,lang)}</p>}
            {!serviceConfigured&&<p className="dh-error">{t('联机服务尚未配置。玩法手册可正常阅读。','The room service is not configured. The handbook is available.')}</p>}
            <button className="dh-primary" disabled={loading||!serviceConfigured}><Icon name={tab==='create'?'plus':'door'} size={18}/>{loading?t('正在连接…','Connecting…'):recover?t('恢复我的席位','Restore my seat'):tab==='create'?t('创建私人房间','Create private room'):t('进入房间','Enter room')}</button>
          </form>
          {tab==='join'?<button className="dh-link" disabled={loading} onClick={()=>{setRecover(!recover);setError(undefined);setSecret('');}}>{recover?t('返回昵称入座','Join with a nickname'):t('已有席位？找回席位','Already seated? Recover seat')}</button>:<div className="dh-entry-foot"><Icon name="shield" size={15}/>{t('通过邀请入座，无需注册','Invitation access · No account needed')}</div>}
          {lastSeat && last!==code && <button className="dh-link" onClick={()=>enter(lastSeat)}>{t('返回上次的房间','Return to last room')} · {last}</button>}
        </section>
      </div>
      <section className="dh-guides"><div className="dh-section-title"><div><span className="dh-rule"/><h2>{t('桌边手册','Table handbook')}</h2></div><span className="dh-section-line"/></div>
        <div className="dh-guidegrid">{guides.map((g,i)=><button key={g.image} className="dh-guide" onClick={()=>setGuide(i)}><img src={asset('art/'+g.image+'.webp')} alt=""/><span><b>{translate(g.title)}</b><small>{translate(g.sub)}</small></span><Icon name="arrow" size={14}/></button>)}</div>
      </section>
    </main>
    <footer className="dh-footer"><span><Beacon/>{t('暮港议事厅','Dusk Harbor')}</span><small>{t('自带剧本的多人主持桌','A multiplayer table for your own scripts')}</small></footer>
    <dialog ref={dialog} className="dh-dialog" onCancel={()=>setGuide(null)} onClose={()=>setGuide(null)} onClick={e=>{if(e.target===dialog.current)setGuide(null);}}>
      {guide!==null&&<article><div className="dh-dialog-top"><span><Icon name="book"/>{t('桌边手册','Table handbook')}</span><button aria-label={t('关闭手册','Close handbook')} onClick={()=>setGuide(null)}><Icon name="close"/></button></div>
      <nav>{guides.map((g,i)=><button aria-pressed={guide===i} key={g.image} onClick={()=>setGuide(i)}>{translate(g.title)}</button>)}</nav>
      <img className="dh-dialog-art" src={asset('art/'+guides[guide].image+'.webp')} alt=""/><h2>{translate(guides[guide].title)}</h2><ol>{guides[guide].steps.map(step=><li key={step[0]}>{translate(step)}</li>)}</ol></article>}
    </dialog>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
