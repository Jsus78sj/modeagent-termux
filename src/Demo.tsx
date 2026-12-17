import React, { useEffect, useRef, useState } from 'react';
import './demo.css';

const paths: Record<string,string>={chat:'M21 11.5a8 8 0 0 1-8 8H7l-4 2v-5a8 8 0 0 1-1-4 8 8 0 0 1 8-8h3a8 8 0 0 1 8 7 Z',files:'M3 8V5a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM3 9h18',plus:'M12 5v14M5 12h14',search:'M21 21l-5-5m2-5a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',send:'M3 11l18-8-8 18-3-7-7-3Zm7 3L21 3',wave:'M2 12h4l3-7 4 14 3-7h6',spark:'M12 2v20M2 12h20M5 5l14 14M19 5 5 19',down:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',circle:'M12 3a9 9 0 1 1-9 9 9 9 0 0 1 9-9Zm0 4v5m0 4v.1',list:'M4 6h16M4 12h16M4 18h16',arrow:'M5 12h14m-6-6 6 6-6 6',clip:'m10 14 6-6a2 2 0 1 1 3 3l-8 8a4 4 0 1 1-6-6l8-8',x:'M6 6l12 12M18 6 6 18',code:'m8 6-6 6 6 6m8-12 6 6-6 6m-2-14-4 16',check:'m5 12 5 5 9-10'};
function I({name,size=20}:{name:string,size?:number}){return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>}
const demoFiles=[
 {id:'sample-zip',name:'modeagent-web-demo.zip',type:'ZIP',desc:'حزمة مثال تحتوي على صفحة ويب وشرح قصير.',url:'./samples/modeagent-web-demo.zip'},
 {id:'sample-check',name:'demo-checklist.txt',type:'TXT',desc:'قائمة قصيرة لاختبار البث والاستئناف.',url:'./samples/demo-checklist.txt'},
];
type Msg={id:string,who:'user'|'assistant',text:string,files?:string[]};
type Thread={id:string,title:string,description:string,icon:string,msgs:Msg[]};
type Job={id:string,chat:string,chunks:string[],next:number,files:string[],status:'sending'|'offline'|'done'};
const initial:Thread[]=[
{id:'web',title:'تجربة بناء موقع',description:'رد مباشر وملفات جاهزة',icon:'code',msgs:[{id:'q1',who:'user',text:'سوّي لي صفحة بسيطة تعرض مشروعي.'},{id:'a1',who:'assistant',text:'جهزت لك مثالاً بسيطاً: صفحة عربية متجاوبة، ومعها ملف تعليمات للاختبار. تقدر تفتح الملفات من البطاقات أو من تبويب «الملفات».',files:['sample-zip']}]},
{id:'restore',title:'استئناف الرد',description:'تجربة انقطاع الاتصال',icon:'wave',msgs:[{id:'a2',who:'assistant',text:'أرسل رسالة تجريبية، واضغط «محاكاة انقطاع» أثناء ظهور الرد. سيبقى النص الذي وصل مكانه. اضغط «استئناف الاتصال» ليكمل الرد نفسه.'}]},
{id:'files',title:'تجربة الملفات',description:'معاينة ملفات المثال',icon:'files',msgs:[{id:'a3',who:'assistant',text:'هذه ملفات مرفقة للتجربة، وليست ناتجة عن حسابك أو السيرفر.',files:['sample-zip','sample-check']}]},
];
const textResponse=['وصل طلبك في المحاكاة. سأجهز لك مثالاً صغيراً حتى تقدر تشوف شكل الرد تدريجياً.', 'أول خطوة: نرتب شاشة بعنوان واضح ومساحة للمحتوى، ونخلي العرض مناسباً للجوال.', 'ثاني خطوة: نراجع الروابط والنصوص، ونحفظ النتيجة في ملف بسيط يفتح من المتصفح.', 'انتهى الرد التجريبي. أرفقت ملفات نموذجية جاهزة لتجربة العرض والتنزيل.'];
const replyChunks=()=>textResponse.flatMap(p=>p.split(/(?<=\s)/u).reduce<string[]>((a,w,i)=>{if(i%5===0)a.push('');a[a.length-1]+=w;return a},[]).map((x,i,a)=>i===a.length-1?x+'\n\n':x));

export function Demo({standalone=false,sampleUrls={}}:{standalone?:boolean,sampleUrls?:Record<string,string>}){
 const [threads,setThreads]=useState<Thread[]>(initial),[selected,setSelected]=useState('web'),[view,setView]=useState<'chat'|'files'>('chat'),[menu,setMenu]=useState(false),[query,setQuery]=useState(''),[drafts,setDrafts]=useState<Record<string,string>>({}),[jobs,setJobs]=useState<Record<string,Job>>({}),[offline,setOffline]=useState(false),[toast,setToast]=useState(''),[openFile,setOpenFile]=useState<string|null>(null),[attach,setAttach]=useState<string|null>(null),[info,setInfo]=useState(false);
 const nextId=useRef(1), seen=useRef(new Set<string>()), draftRef=useRef<HTMLTextAreaElement>(null), scroll=useRef<HTMLDivElement>(null), dialog=useRef<HTMLDialogElement>(null);
 const current=threads.find(c=>c.id===selected)??threads[0], currentJob=jobs[current.id], waiting=!!currentJob&&currentJob.status!=='done';
 const file=demoFiles.find(f=>f.id===openFile), draft=drafts[current.id]??'', matched=threads.filter(x=>(x.title+' '+x.description).includes(query.trim()));
 useEffect(()=>{const d=dialog.current;if(!d)return;if((file||info)&&!d.open)d.showModal();if(!file&&!info&&d.open)d.close()},[file,info]);
 useEffect(()=>{if(!toast)return;const t=setTimeout(()=>setToast(''),2400);return()=>clearTimeout(t)},[toast]);
 useEffect(()=>{if(offline)return;const live=Object.values(jobs).filter(j=>j.status==='sending');if(!live.length)return;const t=setTimeout(()=>{
   for(const j of live){const seq=`${j.id}:${j.next}`;if(seen.current.has(seq))continue;seen.current.add(seq);const last=j.next===j.chunks.length-1;
     setThreads(all=>all.map(c=>c.id===j.chat?{...c,msgs:c.msgs.map(m=>m.id===j.id?{...m,text:m.text+j.chunks[j.next],files:last?j.files:undefined}:m)}:c));
     setJobs(all=>all[j.chat]?.id===j.id?{...all,[j.chat]:{...j,next:j.next+1,status:last?'done':'sending'}}:all);
   }
 },290);return()=>clearTimeout(t)},[jobs,offline]);
 useEffect(()=>{if(scroll.current&&currentJob?.status==='sending')scroll.current.scrollTop=scroll.current.scrollHeight},[currentJob?.next,currentJob?.status]);
 useEffect(()=>{if(scroll.current)scroll.current.scrollTop=0;setAttach(null)},[selected,view]);
 function switchTo(id:string){setSelected(id);setView('chat');setMenu(false)}
 function newChat(){const id='local-'+nextId.current++;setThreads(old=>[{id,title:'محادثة جديدة',description:'ما أرسلت أي رسالة بعد',icon:'chat',msgs:[]},...old]);switchTo(id);setQuery('');setTimeout(()=>draftRef.current?.focus(),0)}
 function connection(){const on=!offline;setOffline(on);setJobs(all=>Object.fromEntries(Object.entries(all).map(([k,j])=>[k,j.status==='done'?j:{...j,status:on?'offline':'sending'}])));setToast(on?'تمت محاكاة انقطاع الاتصال':'عاد الاتصال التجريبي')}
 function send(){const prompt=draft.trim();if(offline||waiting||(!prompt&&!attach))return;const id='response-'+nextId.current++;const who={id:id+'-user',who:'user' as const,text:prompt+(attach?'\nمرفق تجريبي: '+(demoFiles.find(f=>f.id===attach)?.name??''):'')};
  setThreads(all=>all.map(c=>c.id===current.id?{...c,title:c.msgs.length?c.title:prompt.slice(0,32)||'محادثة بملف',description:'محادثة تجريبية',msgs:[...c.msgs,who,{id,who:'assistant' as const,text:''}]}:c));setDrafts(all=>({...all,[current.id]:''}));setAttach(null);
  setJobs(all=>({...all,[current.id]:{id,chat:current.id,chunks:replyChunks(),next:0,status:'sending',files:['sample-zip','sample-check']}}));
 }
 function card(id:string){const f=demoFiles.find(x=>x.id===id);if(!f)return null;return <div className="ma-file" key={f.id}><span className="ma-fileIcon"><I name="files" size={19}/><small>{f.type}</small></span><span className="ma-fileText"><bdi>{f.name}</bdi><small>{f.desc}</small></span>{standalone?<a className="ma-iconbtn" aria-label={'تنزيل '+f.name} href={sampleUrls[f.id]??f.url} download={f.name}><I name="down" size={18}/></a>:<button type="button" className="ma-iconbtn" aria-label={'معاينة '+f.name} onClick={()=>setOpenFile(f.id)}><I name="arrow" size={18}/></button>}</div>}
 return <div className="ma-shell" dir="rtl" lang="ar">
  <header className="ma-top"><div className="ma-brand"><span className="ma-logo"><I name="spark" size={21}/></span><span><strong dir="ltr">ModeAgent<span className="ma-web"> WEB</span></strong><small>مساحة عمل الوكيل</small></span></div><div className="ma-topmeta"><span className="ma-badge"><i/> نسخة تجريبية</span><button type="button" className="ma-iconbtn" aria-label="حول النسخة" onClick={()=>setInfo(true)}><I name="circle"/></button></div></header>
  <div className="ma-grid">
   <aside className={'ma-nav '+(menu?'ma-navopen':'')} aria-label="المحادثات">
    <div className="ma-navtitle"><span className="ma-kicker">مساحة العمل</span><h2>المحادثات</h2><button type="button" className="ma-iconbtn ma-menu ma-navclose" aria-label="إغلاق القائمة" onClick={()=>setMenu(false)}><I name="x"/></button></div>
    <button type="button" className="ma-new" onClick={newChat}><I name="plus" size={19}/>محادثة جديدة</button>
    <label className="ma-search"><I name="search" size={18}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="بحث في المحادثات" aria-label="بحث في المحادثات"/></label>
    <span className="ma-listlabel">المحادثات الأخيرة</span>
    <div className="ma-threadlist">{matched.map(t=><button type="button" key={t.id} className={'ma-thread '+(t.id===current.id&&view==='chat'?'ma-current':'')} onClick={()=>switchTo(t.id)}><span className="ma-threadIcon"><I name={t.icon} size={18}/></span><span><strong>{t.title}</strong><small>{t.description}</small></span></button>)}{!matched.length&&<p className="ma-emptylist">ما في محادثات تطابق البحث.</p>}</div>
    <div className="ma-navbottom"><button type="button" className={'ma-link '+(view==='files'?'ma-linkcurrent':'')} onClick={()=>{setView('files');setMenu(false)}}><I name="files" size={19}/> الملفات</button><small>البيانات المعروضة أمثلة فقط</small></div>
   </aside>
   <section className="ma-main" aria-label={view==='chat'?'المحادثة الحالية':'الملفات التجريبية'}>
     <div className="ma-head"><div className="ma-headtitle"><button type="button" className="ma-iconbtn ma-menu" aria-label={menu?'إغلاق قائمة المحادثات':'قائمة المحادثات'} aria-expanded={menu} onClick={()=>setMenu(!menu)}><I name={menu?'x':'list'}/></button><span className="ma-roomIcon"><I name={view==='chat'?current.icon:'files'} size={20}/></span><span><span className="ma-kicker">{view==='chat'?'المحادثة الحالية':'مساحة العمل'}</span><h1>{view==='chat'?current.title:'الملفات التجريبية'}</h1></span></div><span className={'ma-live '+(offline?'ma-liveoff':'')}><i/>{offline?'غير متصل':'محاكاة محلية'}</span></div>
     <div className="ma-note"><I name="circle" size={16}/><span>عرض تجريبي. لا اتصال بالسيرفر ولا تسجيل دخول.</span><button type="button" className="ma-mobileconnect" onClick={connection}>{offline?"استئناف الاتصال":"محاكاة انقطاع"}</button></div>
     {view==='chat'?<>
      <div className="ma-scroll" ref={scroll} aria-label="الرسائل">
       <div className="ma-date"><span/> تجربة المحادثة <span/></div>
       {current.msgs.length===0&&<div className="ma-welcome"><span className="ma-roomIcon"><I name="chat"/></span><h2>ابدأ بطلب بسيط</h2><p>مثلاً: سوّي لي صفحة تعرض مشروعي.</p></div>}
       {current.msgs.map(m=><div className={'ma-msg ma-'+m.who} key={m.id} data-msgid={m.id}>
        {m.who==='assistant'&&<div className="ma-avatar"><I name="spark" size={17}/></div>}
        <div className="ma-msgbody"><div className="ma-msglabel">{m.who==='assistant'?'الوكيل التجريبي':'أنت'}</div><div className="ma-bubble" dir="auto">{m.text||(offline?'بانتظار عودة الاتصال…':'جاري تجهيز الرد…')}{currentJob?.id===m.id&&currentJob.status==='sending'&&m.text&&<i className="ma-cursor"/>}</div>{m.files?.map(card)}</div>
       </div>)}
      </div>
      <div className="ma-composerarea">
       {waiting&&<div className={'ma-replystatus '+(offline?'ma-replyoff':'')} role="status"><I name="wave" size={16}/>{offline?'انقطع الاتصال التجريبي، النص محفوظ':'الوكيل يكتب الرد التجريبي…'}</div>}
       {attach&&<div className="ma-attachpill"><bdi>{demoFiles.find(f=>f.id===attach)?.name}</bdi><button type="button" className="ma-iconbtn" aria-label="إزالة المرفق" onClick={()=>setAttach(null)}><I name="x" size={15}/></button></div>}
       <div className="ma-compose"><button type="button" className="ma-iconbtn" aria-label={attach?'إزالة مرفق المثال':'إرفاق ملف تجريبي'} title="إرفاق ملف تجريبي فقط" onClick={()=>setAttach(attach?null:'sample-check')}><I name="clip"/></button><textarea ref={draftRef} rows={1} maxLength={1000} placeholder="اكتب طلباً للتجربة…" aria-label="اكتب طلباً للتجربة" value={draft} onChange={e=>setDrafts(old=>({...old,[current.id]:e.target.value}))} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();send()}}}/><button type="button" className="ma-send" aria-label="إرسال" disabled={offline||waiting||(!draft.trim()&&!attach)} onClick={send}><I name="send"/></button></div>
       <p className="ma-composernote">الردود أمثلة جاهزة، وليست مخرجات ذكاء اصطناعي حقيقية.</p>
      </div>
     </>:<div className="ma-allfiles"><h2>ملفات جاهزة للاختبار</h2><p>{standalone?'تقدر تنزّل العينات مباشرة من هنا.':'هذه المعاينة تعرض البطاقات. التنزيل الفعلي متاح في حزمة الموقع المستقلة.'}</p>{demoFiles.map(f=>card(f.id))}<button type="button" className="ma-link" onClick={()=>setView('chat')}>الرجوع للمحادثة</button></div>}
   </section>
   <aside className="ma-lab" aria-label="اختبار الاتصال"><div className="ma-labhead"><span className="ma-roomIcon"><I name="wave"/></span><span><span className="ma-kicker">أدوات التجربة</span><h2>اختبار الاتصال</h2></span></div><p>اختبر كيف يبقى الرد في مكانه إذا انقطع الاتصال.</p><ol><li><span>١</span>أرسل رسالة تجريبية.</li><li><span>٢</span>اقطع الاتصال أثناء الرد.</li><li><span>٣</span>استأنف ليكمل نفس الرد.</li></ol><button type="button" className={'ma-connection '+(offline?'ma-connecton':'')} onClick={connection}><I name="wave" size={17}/>{offline?'استئناف الاتصال':'محاكاة انقطاع'}</button><div className="ma-labfoot"><span className="ma-kicker">حالة الطلب</span><strong>{offline?'متوقف مؤقتاً':waiting?'يستقبل الرد':currentJob?.status==='done'?'اكتمل الرد':'بلا طلب نشط'}</strong></div></aside>
  </div>
  <nav className="ma-mobile" aria-label="التنقل"><button type="button" className={view==='chat'?'ma-tabcurrent':''} onClick={()=>{setView('chat');setMenu(!menu)}}><I name="chat" size={18}/><span>المحادثات</span></button><button type="button" className={view==='files'?'ma-tabcurrent':''} onClick={()=>{setView('files');setMenu(false)}}><I name="files" size={18}/><span>الملفات</span></button><button type="button" onClick={newChat}><I name="plus" size={18}/><span>جديدة</span></button></nav>
  <div className="ma-toast" role="status">{toast}</div>
  <dialog className="ma-modal" ref={dialog} onClose={()=>{setOpenFile(null);setInfo(false)}}><button type="button" className="ma-iconbtn ma-close" aria-label="إغلاق" onClick={()=>{setOpenFile(null);setInfo(false)}}><I name="x"/></button>{file?<><span className="ma-roomIcon"><I name="files"/></span><h2 dir="ltr">{file.name}</h2><p>{file.desc}</p><p>هذا ملف عينة، وليس ملفاً من حسابك. النسخة المستقلة من الموقع تتيح تنزيله.</p></>:<><span className="ma-roomIcon"><I name="circle"/></span><h2>عن هذه التجربة</h2><p>هذه واجهة مستقلة تحاكي ModeAgent. ما تكتبه يبقى في هذه الصفحة إلى أن تغلقها. لا تُرسل الرسائل إلى أي سيرفر ولا تُبنى تطبيقات فعلية.</p></>}</dialog>
 </div>
}
