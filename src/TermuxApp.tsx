import React,{useEffect,useRef,useState} from 'react';
import {Demo} from './Demo';
import {sampleUrls} from './assetData';
import './termux.css';

const chatApi='/api/conversations';
const valid=(s:any)=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(s);
const cidPath=(id:string)=>`${chatApi}/${encodeURIComponent(id)}`;
const envelope=(p:any)=>p?.data&&typeof p.data==='object'?p.data:p;
const arr=(x:any):any[]=>Array.isArray(x)?x:[];
const textParts=(p:any)=>arr(p).map(a=>a?.type==='text'&&typeof a?.text==='string'?a.text:'').join('');
const assistantParts=(r:any)=>{if(Array.isArray(r?.parts))return r.parts;return arr(r?.output).filter(o=>o?.role==='assistant').flatMap(o=>arr(o?.parts))};
const phase=(s:any)=>String(s??'').toLowerCase();
const finished=(s:string)=>['completed','complete','succeeded'].includes(s);
const failed=(s:string)=>['failed','error','incomplete','cancelled','canceled','stopped','requires_action','requires_input'].includes(s);
const str=(x:any)=>typeof x==='string'?x:'';
const safeErr=(e:unknown)=>e instanceof Error?e.message:'تعذّر الاتصال.';
const errors:Record<string,string>={login_failed:'السيرفر رفض تسجيل الدخول. تحقّق من كلمة المرور والحساب.',signed_out:'انتهت الجلسة المحلية. سجّل الدخول مجدداً.',gateway_unavailable:'تعذّر الوصول إلى البوابة أو قراءة ردها.',gateway_http_429:'السيرفر يحدّ من الطلبات. انتظر قليلاً ثم حاول من جديد.',rate_limited:'السيرفر يحدّ من الطلبات. انتظر ثم حاول مجدداً.',gateway_http_403:'السيرفر رفض الوصول لهذا الطلب.',gateway_http_401:'البوابة رفضت الجلسة. سجّل الخروج ثم الدخول مجدداً.',gateway_stream_invalid:'السيرفر لم يرسل بثاً قابلاً للعرض.',gateway_json_invalid:'صيغة رد السيرفر غير متوافقة.'};

async function fetchJson(path:string,payload?:unknown){
 const ctl=new AbortController();const timer=window.setTimeout(()=>ctl.abort(),28000);
 try{
   const res=await fetch(path,{method:payload!==undefined?'POST':'GET',credentials:'same-origin',cache:'no-store',signal:ctl.signal,...(payload!==undefined?{headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}:{})});
   const data=await res.json();
   if(!res.ok||data?.ok===false)throw new Error(errors[data?.error]??`تعذّر إكمال الطلب (${res.status}).`);
   return data;
 } catch(e){if(ctl.signal.aborted)throw new Error('انتهت مهلة الاتصال بالبوابة.');throw e}finally{clearTimeout(timer)}
}

type Chat={id:string,title:string};
type Msg={key:string, id:string, role:'assistant'|'user', text:string,files?:FileItem[]};
type FileItem={id:string,name:string,size:number};
type Pending={chat:string,wire:string,reply:string,assistant:string,text:string,label:string,working:boolean,files:FileItem[]};
const fileTypes=new Set(['data-file-shared','file-shared','file','artifact','data-artifact']);
function fileOf(raw:any):FileItem|null{
 const r={...raw,...(raw?.data??{}),...(raw?.artifact??raw?.file??raw?.data?.artifact??raw?.data?.file??{})};
 const id=[r.artifactId,r.artifact_id,r.fileId,r.file_id,r.aid,r.id].find(valid);
 if(!id)return null;
 const name=[r.filename,r.fileName,r.file_name,r.name,r.title].map(str).find(n=>n.trim())||id;
 return {id,name:name.trim().slice(0,140),size:Math.max(0,Number(r.sizeBytes??r.size_bytes??r.byteSize??r.size)||0)};
}
function uniqueFiles(a:FileItem[],b:FileItem[]){
 const byId=new Map(a.map(x=>[x.id,x]));
 for(const f of b){const old=byId.get(f.id);byId.set(f.id,{...f,name:f.name===f.id&&old?old.name:f.name,size:f.size||old?.size||0})}
 return [...byId.values()];
}
function fileParts(parts:any){return arr(parts).filter(p=>fileTypes.has(p?.type)).map(fileOf).filter((x):x is FileItem=>!!x);}
const mentionsFile=(s:string,name:string)=>{if(!name||name.length<5)return false;const text=s.toLowerCase(),n=name.toLowerCase();let at=text.indexOf(n);while(at>=0){const before=text[at-1]??'',after=text[at+n.length]??'';if(!/[a-z0-9_.-]/i.test(before)&&!/[a-z0-9_.-]/i.test(after))return true;at=text.indexOf(n,at+Math.max(1,n.length));}return false;};
const namedFiles=(s:string)=>[...new Set(s.match(/[\p{L}\p{N}][\p{L}\p{N}_.-]*\.(?:apk|zip)\b/giu)??[])];
function getMessages(x:any):Msg[]{return arr(x?.data??x?.messages??x).filter(m=>['user','assistant'].includes(m?.role)).map((m,i)=>({id:str(m.id??m.messageId??m.message_id),key:str(m.id??m.messageId??m.message_id)||`msg-${i}`,role:m.role,text:textParts(m.parts)||str(m.content)||str(m.text),files:uniqueFiles(fileParts(m.parts),arr(m.files).map(fileOf).filter((f):f is FileItem=>!!f))})).filter(m=>m.text.trim()||m.files.length);}
function belongs(r:any,p:Pending){
 const inId=str(r?.inputMessageId??r?.input_message_id??r?.userMessageId??r?.user_message_id??r?.input?.id);
 if(inId&&inId===p.wire)return true;
 return !!p.assistant&&arr(r?.output).some(m=>m?.role==='assistant'&&(m.id??m.messageId)===p.assistant);
}
function historyMatch(server:any,p:Pending){return arr(server?.data??server?.messages??server).find(m=>m?.role==='assistant'&&((p.assistant&&(m.id??m.messageId??m.message_id)===p.assistant)||(p.reply&&(m.responseId??m.response_id)===p.reply)||(m.inputMessageId??m.input_message_id??m.inReplyTo??m.in_reply_to)===p.wire));}
function showSize(n:number){return n>=1048576?`${(n/1048576).toFixed(1)} MB`: n>0?`${Math.ceil(n/1024)} KB`:''}

export function TermuxApp(){
 const [info,setInfo]=useState<{mode:string,signedIn:boolean}|null>(null),[fault,setFault]=useState('');
 useEffect(()=>{fetchJson('/api/info').then(setInfo).catch(e=>setFault(safeErr(e)))},[]);
 if(fault)return <div className="mt-error mt-unavailable" role="alert"><h1>الواجهة المحلية غير متصلة</h1><p>شغّل ModeAgent في Termux على نفس المنفذ الذي فتحته في المتصفح، ثم حاول مرة أخرى.</p><button type="button" className="mt-install-button" onClick={()=>location.reload()}>إعادة المحاولة</button></div>;
 if(!info)return <div className="mt-loading">جاري التحقق من تشغيل ModeAgent محلياً…</div>;
 if(info.mode==='demo')return <Demo standalone sampleUrls={sampleUrls}/>;
 return <Real mode={info.mode} signedIn={info.signedIn} onSession={signedIn=>setInfo({...info,signedIn})}/>;
}

function Real({mode,signedIn,onSession}:{mode:string,signedIn:boolean,onSession:(s:boolean)=>void}){
 const legacy=mode==='legacy';
 const [password,pw]=useState(''),[ack,setAck]=useState(false),[loginBusy,loginSet]=useState(false),[error,fail]=useState('');
 const [chats,list]=useState<Chat[]>([]),[cursor,setCursor]=useState(''),[selected,select]=useState(''),[query,setQuery]=useState(''),[drawer,setDrawer]=useState(false),[drafts,setDrafts]=useState<Record<string,string>>({}),[newBusy,setNewBusy]=useState(false),[listBusy,setListBusy]=useState(false),[threadBusy,setThreadBusy]=useState(false),[threadError,setThreadError]=useState(''),[msgMap,setMsgMap]=useState<Record<string,Msg[]>>({}),[fileMap,setFileMap]=useState<Record<string,FileItem[]>>({}),[fileError,setFileError]=useState(''),[tab,setTab]=useState<'chat'|'files'>('chat'),[pending,setPending]=useState<Record<string,Pending>>({});
 const pendingRef=useRef<Record<string,Pending>>({}), recoveries=useRef(new Set<string>()), controllers=useRef<Record<string,AbortController>>({}), viewStamp=useRef(0), scroll=useRef<HTMLDivElement>(null);
 const draft=drafts[selected]??'', current=chats.find(c=>c.id===selected), job=pending[selected], files=fileMap[selected]??[];
 function patch(id:string,fn:(p:Pending)=>Pending){const p=pendingRef.current[id];if(!p)return;const next=fn(p);pendingRef.current={...pendingRef.current,[id]:next};setPending(pendingRef.current);}
 function setTurn(p:Pending){pendingRef.current={...pendingRef.current,[p.chat]:p};setPending(pendingRef.current)}
 function localMessage(p:Pending){if(!p.text&&!p.files.length)return;setMsgMap(all=>{const rows=all[p.chat]??[];if(rows.some(m=>m.key===p.wire+':reply'))return {...all,[p.chat]:rows.map(m=>m.key===p.wire+':reply'?{...m,text:p.text,files:p.files}:m)};return {...all,[p.chat]:[...rows,{key:p.wire+':reply',id:p.assistant,role:'assistant',text:p.text,files:p.files}]}})}
 function storeFiles(c:string,files:FileItem[]){if(files.length)setFileMap(all=>({...all,[c]:uniqueFiles(all[c]??[],files)}))}
 function attachFiles(c:string,files:FileItem[]){if(!files.length)return;storeFiles(c,files);patch(c,p=>({...p,files:uniqueFiles(p.files,files)}))}
 async function refreshList(next?:string){ setListBusy(true);fail('');try{
   const d=envelope(await fetchJson(chatApi+(next?'?cursor='+encodeURIComponent(next):'')));
   const rows=arr(d?.data??d?.conversations??d).filter(x=>valid(x?.id??x?.conversationId)).map(x=>({id:x.id??x.conversationId,title:str(x.title??x.name)||'محادثة بلا عنوان'}));
   if(next)list(old=>Array.from(new Map([...old,...rows].map(c=>[c.id,c])).values()));else list(rows);
   setCursor(d?.hasMore?str(d?.nextCursor):'');
   if(!selected&&rows[0])choose(rows[0].id);
 }catch(e){fail(safeErr(e))}finally{setListBusy(false)}}
 async function refreshFiles(c:string,stamp?:number){try{const d=await fetchJson(cidPath(c)+'/files');const rows=arr(d?.files).map(fileOf).filter((f):f is FileItem=>!!f);storeFiles(c,rows);if(stamp===undefined||stamp===viewStamp.current)setFileError('');return rows;}catch(e){if(stamp===undefined||stamp===viewStamp.current)setFileError(safeErr(e));return null}}
 async function choose(c:string){select(c);setTab('chat');setDrawer(false);setThreadError('');setFileError('');const stamp=++viewStamp.current;setThreadBusy(true);
  void refreshFiles(c,stamp);
  try{const d=envelope(await fetchJson(cidPath(c)+'/messages'));if(stamp===viewStamp.current&&!pendingRef.current[c]){const rows=getMessages(d);setMsgMap(all=>({...all,[c]:rows}));storeFiles(c,rows.flatMap(m=>m.files??[]));}}
  catch(e){if(stamp===viewStamp.current)setThreadError(safeErr(e));}finally{if(stamp===viewStamp.current)setThreadBusy(false)}
 }
 useEffect(()=>{if(signedIn)void refreshList()},[signedIn]);
 useEffect(()=>{if(scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight},[selected,job?.text,job?.files.length,files.length]);
 async function login(){if(!password||loginBusy||(legacy&&!ack))return;loginSet(true);fail('');const value=password;pw('');try{await fetchJson('/api/login',{password:value,acknowledgeUnencrypted:ack});onSession(true);}catch(e){fail(safeErr(e));}finally{loginSet(false)}}
 async function logout(){fail('');try{await fetchJson('/api/logout',{});Object.values(controllers.current).forEach(c=>c.abort());controllers.current={};pendingRef.current={};setPending({});setMsgMap({});setFileMap({});setDrafts({});list([]);select('');setCursor('');setAck(false);onSession(false);}catch(e){fail(safeErr(e))}}
 async function create(){if(newBusy)return;setNewBusy(true);fail('');try{const d=envelope(await fetchJson(chatApi,{title:'محادثة جديدة'}));const id=d?.id??d?.conversationId;if(!valid(id))throw new Error('الرد لم يتضمن معرّف محادثة. حدّث القائمة قبل إعادة المحاولة.');list(old=>[{id,title:'محادثة جديدة'},...old.filter(r=>r.id!==id)]);await choose(id);}catch(e){fail(safeErr(e))}finally{setNewBusy(false)}}
 async function finish(c:string,label:string){patch(c,p=>({...p,working:false,label}));const p=pendingRef.current[c];if(p)localMessage(p);void refreshFiles(c,viewStamp.current);}
 async function recover(c:string){if(!pendingRef.current[c]||recoveries.current.has(c))return;recoveries.current.add(c);patch(c,p=>({...p,working:true,label:'جاري التحقق من نفس الرد دون إعادة الإرسال…'}));
  try{for(let i=0;i<5;i++){
    const p=pendingRef.current[c];if(!p)return;let r:any=null;
    if(p.reply){try{r=envelope(await fetchJson(cidPath(c)+'/responses/'+p.reply))}catch{}}
    else {
      try{const state=envelope(await fetchJson(cidPath(c)+'/state'));const rid=state?.activeResponseId??state?.active_response_id;if(valid(rid)){const candidate=envelope(await fetchJson(cidPath(c)+'/responses/'+rid));if(belongs(candidate,p)){r=candidate;patch(c,z=>({...z,reply:rid}));}}}catch{}
    }
    if(!r){try{const hist=envelope(await fetchJson(cidPath(c)+'/messages'));const item=historyMatch(hist,p);if(item){r=item;}}catch{}}
    if(r){const parts=assistantParts(r),text=textParts(parts),s=phase(r.status??r.state);attachFiles(c,fileParts(parts));if(text)patch(c,z=>({...z,text:(text.startsWith(z.text)||(finished(s)&&text.length>=z.text.length))?text:z.text}));
     if(finished(s)){await finish(c,(pendingRef.current[c]?.text||pendingRef.current[c]?.files.length)?'اكتمل الرد':'السيرفر أنهى الطلب دون نص ظاهر');return;}
     if(failed(s)){await finish(c,['requires_action','requires_input'].includes(s)?'الرد يحتاج إجراءً غير متاح في نسخة الويب':'السيرفر لم يكمل الرد');return;}
    }
    if(i<4)await new Promise(resolve=>setTimeout(resolve,Math.min(9500,2600+i*1500)));
  }
  await finish(c,'تعذّر تأكيد اكتمال الرد. احتفظنا بالنص ولم نعد إرسال طلبك.');
  }finally{recoveries.current.delete(c)}
 }
 async function send(){const c=selected, text=draft.trim();if(!c||!text||pendingRef.current[c]?.working)return;
  const wire=crypto.randomUUID(), controller=new AbortController();controllers.current[c]=controller;
  setDrafts(all=>({...all,[c]:''}));setTurn({chat:c,wire,reply:'',assistant:'',text:'',label:'بانتظار بدء البث…',working:true,files:[]});
  setMsgMap(all=>({...all,[c]:[...(all[c]??[]),{id:wire,key:wire,role:'user',text}]}));
  let done=false, explicit='';
  function evt(line:string){if(line==='[DONE]'){done=true;return true}let j:any;try{j=JSON.parse(line)}catch{return false}
   const type=str(j?.type);if(fileTypes.has(type)){const file=fileOf(j);if(file)attachFiles(c,[file]);}
   const rid=j?.responseId??j?.response_id??j?.data?.responseId??(type==='response.created'?j?.response?.id:undefined);
   const sid=type==='start'?(j?.messageId??j?.message_id):'';const delta=type==='text-delta'?str(j?.delta??j?.text):'';
   if(valid(rid)||valid(sid)||delta)patch(c,p=>({...p,reply:p.reply||(valid(rid)?rid:''),assistant:p.assistant||(valid(sid)?sid:''),text:p.text+delta,label:delta?'الرد يصل الآن…':p.label}));
   if(['error','response.error','response.failed','data-error','data-stopped'].includes(type))explicit='السيرفر أوقف الرد أو رفضه.';
   if(type==='data-clarify-request'||type==='data-auth-request')explicit='الوكيل يطلب إجراءً غير متاح في نسخة الويب. راجع التطبيق الأصلي.';
   if(type==='finish'&&['stop','completed'].includes(j?.finishReason)||type==='response.completed')done=true;
   if(type==='finish'&&['length','error','content-filter'].includes(j?.finishReason))explicit='السيرفر أنهى الرد قبل اكتماله.';
   return true;
  }
  try{
   const res=await fetch(cidPath(c)+'/send',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text,messageId:wire}),credentials:'same-origin',signal:controller.signal});
   if(!res.ok){const d=await res.json().catch(()=>null);if(res.status<500)explicit=errors[d?.error]??`السيرفر رفض الطلب (${res.status}).`;else throw new Error('Gateway unavailable');}
   else{
     if(!res.body)throw new Error('Missing stream');const reader=res.body.pipeThrough(new TextDecoderStream()).getReader();let rem='',multi='';
     try{while(!(done||explicit)){
       const {done:end,value}=await reader.read();if(end)break;rem+=value;
       let nl;while(!(done||explicit)&&(nl=rem.indexOf('\n'))>=0){const line=rem.slice(0,nl).trim();rem=rem.slice(nl+1);
        if(line.startsWith('data:')){const body=line.slice(5).trim();if(multi)multi+='\n'+body;else if(!evt(body))multi=body;}
        else if(!line&&multi){evt(multi);multi='';}
        else if(line.startsWith('{')||line==='[DONE]')evt(line);
       }
       if(rem.length>262144||multi.length>262144)throw new Error('Too much buffer');
     }
     if(!explicit&&!done&&rem.trim().startsWith('data:'))evt(rem.trim().slice(5).trim());
     }finally{await reader.cancel().catch(()=>{});}
   }
  }catch{ /* An uncertain failure goes only to read-only recovery. */ }
  finally{delete controllers.current[c];}
  if(!pendingRef.current[c])return;
  if(explicit)await finish(c,explicit);
  else if(done&&(pendingRef.current[c]?.text||pendingRef.current[c]?.files.length))await finish(c,'اكتمل الرد');
  else void recover(c);
 }
 const rows=msgMap[selected]??[];
 const showReply=job?{key:job.wire+':reply',id:job.assistant,role:'assistant' as const,text:job.text||(job.files.length?'':job.label),files:job.files}:null;
 const shown=showReply?(rows.some(m=>m.key===showReply.key)?rows.map(m=>m.key===showReply.key?showReply:m):[...rows,showReply]):rows;
 function fileCard(f:FileItem){return <div className="ma-file" key={f.id}><span className="ma-fileIcon" aria-hidden="true">▤</span><span className="ma-fileText"><bdi>{f.name}</bdi><small>{showSize(f.size)}</small></span><a className="ma-iconbtn" aria-label={'تنزيل '+f.name} title="تنزيل الملف" href={`${cidPath(selected)}/download/${encodeURIComponent(f.id)}?name=${encodeURIComponent(f.name)}`} download={f.name}>↓</a></div>}
 function chatMessage(m:Msg){
  const attached=m.files??[];
  const mentioned=m.role==='assistant'?files.filter(f=>mentionsFile(m.text,f.name)):[];
  // A text mention alone cannot choose between multiple artifacts with the same name.
  const cards=m.role==='assistant'?uniqueFiles(attached,mentioned.filter(f=>!mentioned.some(g=>f.id!==g.id&&f.name.toLowerCase()===g.name.toLowerCase()))):[];
  const missing=m.role==='assistant'&&!threadBusy&&(!job?.working||m.key!==showReply?.key)&&namedFiles(m.text).some(name=>!cards.some(f=>f.name.toLowerCase()===name.toLowerCase()));
  return <div key={m.key} className={'ma-msg ma-'+m.role}><div className="ma-msgbody"><div className="ma-msglabel">{m.role==='assistant'?'الوكيل':'أنت'}</div>{m.text&&<div className="ma-bubble" dir="auto">{m.text}</div>}{cards.length>0&&<div className="mt-attachments">{cards.map(fileCard)}</div>}{missing&&<div className="mt-file-note"><p>{fileError||'بعض الأسماء المذكورة في الرد لا تقابل ملفاً مؤكداً للتنزيل.'}</p><button type="button" className="ma-link" onClick={()=>void refreshFiles(selected,viewStamp.current)}>تحديث الملفات</button></div>}</div></div>
 }
 return <div className="ma-shell mt" dir="rtl" lang="ar">
  <header className="ma-top"><div className="ma-brand"><span className="ma-logo" aria-hidden="true">✳</span><span><strong dir="ltr">ModeAgent<span className="ma-web"> WEB</span></strong><small>واجهة محلية على Termux</small></span></div><span className="ma-badge"><i/>{legacy?'بوابة HTTP القديمة':mode==='fixture'?'بوابة اختبار محلية':'بوابة HTTPS'}</span></header>
  {legacy&&<div className="mt-warning" role="note"><strong>تنبيه أمان: الاتصال بالسيرفر القديم غير مشفّر.</strong><p>كلمة المرور ورموز الجلسة والرسائل والملفات قد يقرأها أو يعدّلها من يراقب الطريق بين جوالك والسيرفر. تشغيل الواجهة محلياً لا يحمي هذا الجزء. إذا لم تقبل الخطر، أوقف Termux وشغّل الوضع التجريبي.</p></div>}
  {!signedIn?<div className="mt-login"><h1>استعادة جلسة ModeAgent</h1><p>استخدم كلمة مرور حسابك الموجود. لا إنشاء حساب جديد. الجلسة في الذاكرة فقط وتنتهي بإيقاف الخادم المحلي.</p><label className="mt-label">كلمة المرور<input type="password" autoComplete="off" value={password} onChange={e=>pw(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')void login()}}/></label>{legacy&&<label className="mt-ack"><input type="checkbox" checked={ack} onChange={e=>setAck(e.target.checked)}/>أفهم أن بياناتي ستُرسل إلى البوابة بدون تشفير.</label>}<button type="button" className="ma-new" disabled={!password||loginBusy||(legacy&&!ack)} onClick={()=>void login()}>{loginBusy?'جاري الاتصال…':'تسجيل الدخول'}</button>{error&&<p className="mt-error" role="alert">{error}</p>}</div>:<div className="ma-grid mt-grid">
   <aside className={'ma-nav '+(drawer?'ma-navopen':'')}><div className="ma-navtitle"><h2>المحادثات</h2><button type="button" className="ma-iconbtn ma-menu ma-navclose" aria-label="إغلاق القائمة" onClick={()=>setDrawer(false)}>×</button></div><button type="button" className="ma-new" disabled={newBusy} onClick={()=>void create()}>{newBusy?'جارٍ إنشاء محادثة…':'＋ محادثة جديدة'}</button><label className="ma-search"><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="البحث في القائمة" aria-label="البحث في المحادثات"/></label><div className="ma-threadlist">{chats.filter(c=>c.title.includes(query.trim())).map(c=><button type="button" className={'ma-thread '+(c.id===selected?'ma-current':'')} key={c.id} onClick={()=>void choose(c.id)}><span className="ma-threadIcon" aria-hidden="true">✦</span><span><strong>{c.title}</strong></span></button>)}{!chats.length&&!listBusy&&<p className="ma-emptylist">لا توجد محادثات ظاهرة.</p>}</div>{cursor&&<button type="button" className="ma-link" disabled={listBusy} onClick={()=>void refreshList(cursor)}>عرض المزيد</button>}<button type="button" className="ma-link" disabled={listBusy} onClick={()=>void refreshList()}>{listBusy?'جاري التحديث…':'تحديث القائمة'}</button><button type="button" className="ma-link" onClick={()=>void logout()}>تسجيل الخروج</button></aside>
   <section className="ma-main"><div className="ma-head"><div className="ma-headtitle"><button type="button" className="ma-iconbtn ma-menu" aria-label="قائمة المحادثات" onClick={()=>setDrawer(!drawer)}>☰</button><span><span className="ma-kicker">{tab==='chat'?'المحادثة الحالية':'ملفات المحادثة'}</span><h1>{current?.title??'اختر محادثة'}</h1></span></div>{current&&<button type="button" className="ma-link" onClick={()=>{const next=tab==='chat'?'files':'chat';setTab(next);if(next==='files')void refreshFiles(selected)}}>{tab==='chat'?'الملفات':'المحادثة'}</button>}</div>
    {(error||threadError)&&<p className="mt-error" role="alert">{error||threadError}</p>}
    {tab==='chat'?<><div className="ma-scroll" ref={scroll}>{threadBusy&&<div className="ma-welcome"><p>جاري تحميل الرسائل…</p></div>}{!shown.length&&!threadBusy&&<div className="ma-welcome"><p>{current?'لا توجد رسائل هنا بعد.':'افتح محادثة أو أنشئ واحدة من القائمة.'}</p></div>}{shown.map(chatMessage)}</div>{current&&<div className="ma-composerarea">{job&&<div className="ma-replystatus" role="status">{job.label}{!job.working&&!job.label.startsWith('اكتمل')&&<button type="button" className="ma-link" onClick={()=>void recover(selected)}>متابعة نفس الرد</button>}</div>}<div className="ma-compose"><textarea rows={1} maxLength={16000} aria-label="اكتب طلبك" placeholder="اكتب طلبك…" value={draft} onChange={e=>setDrafts(o=>({...o,[selected]:e.target.value}))} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();void send()}}}/><button type="button" className="ma-send" aria-label="إرسال" disabled={!draft.trim()||job?.working} onClick={()=>void send()}>↑</button></div></div>}</>:<div className="ma-allfiles"><h2>ملفات هذه المحادثة</h2>{fileError&&<p role="alert">{fileError}</p>}{!files.length&&!fileError&&<p>لا توجد ملفات ظاهرة.</p>}{files.map(fileCard)}<button type="button" className="ma-link" onClick={()=>void refreshFiles(selected)}>تحديث الملفات</button></div>}
   </section></div>}
 </div>
}
