import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {TermuxApp} from './TermuxApp';

type InstallEvent=Event&{prompt():Promise<unknown>};

function InstallOffer(){
 const [event,setEvent]=useState<InstallEvent|null>(null);
 useEffect(()=>{
  const standalone=window.matchMedia('(display-mode: standalone)');
  const offer=(e:Event)=>{if(!standalone.matches&&navigator.onLine){e.preventDefault();setEvent(e as InstallEvent);}};
  const clear=()=>setEvent(null);
  window.addEventListener('beforeinstallprompt',offer);
  window.addEventListener('appinstalled',clear);
  window.addEventListener('offline',clear);
  standalone.addEventListener('change',clear);
  return ()=>{window.removeEventListener('beforeinstallprompt',offer);window.removeEventListener('appinstalled',clear);window.removeEventListener('offline',clear);standalone.removeEventListener('change',clear);};
 },[]);
 if(!event)return null;
 return <aside className="mt-install"><span>افتح مود إيجنت من الشاشة الرئيسية</span><button type="button" className="mt-install-button" onClick={()=>{setEvent(null);void event.prompt().catch(()=>{});}}>تثبيت التطبيق</button></aside>;
}

createRoot(document.getElementById('app')!).render(<><InstallOffer/><TermuxApp/></>);
if(window.isSecureContext&&'serviceWorker' in navigator){
 void navigator.serviceWorker.register('/sw.js',{scope:'/',updateViaCache:'none'}).catch(()=>{});
}
