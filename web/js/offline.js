const timeout=(promise,ms,message)=>new Promise((resolve,reject)=>{
  const id=setTimeout(()=>reject(Error(message)),ms);
  promise.then(value=>{clearTimeout(id);resolve(value);},error=>{clearTimeout(id);reject(error);});
});
function ask(worker,type){
  return new Promise((resolve,reject)=>{
    const channel=new MessageChannel();
    const timer=setTimeout(()=>{channel.port1.close();reject(Error('Offline check timed out. Please reconnect and retry.'));},12000);
    channel.port1.onmessage=event=>{clearTimeout(timer);channel.port1.close();resolve(event.data);};
    worker.postMessage({type},[channel.port2]);
  });
}
const complete=report=>Boolean(report)&&report.ready&&Array.isArray(report.missing)&&!report.missing.length&&report.total>=12;
/** Registers the service worker and reports verified offline readiness. onUpdate fires when a newer version takes over this page. */
export function setupOffline({button,status,onUpdate}){
  if(!('serviceWorker' in navigator)||!window.isSecureContext){
    status.textContent='Offline saving needs HTTPS';
    button.disabled=true;return;
  }
  let registration;
  const prepare=async()=>{
    if(!registration||(!registration.active&&!registration.installing))registration=await navigator.serviceWorker.register(new URL('./sw.js',document.baseURI),{scope:new URL('./',document.baseURI).pathname,updateViaCache:'none'});
    return await timeout(navigator.serviceWorker.ready,15000,'App saving is not ready. Connect to the internet and try again.');
  };
  const ready=()=>{status.textContent='Ready offline';status.classList.remove('error');button.textContent='Check offline';};
  // The page that was already controlled keeps running its old scripts after a new worker claims it.
  if(navigator.serviceWorker.controller)navigator.serviceWorker.addEventListener('controllerchange',()=>onUpdate());
  // Installation is automatic, but readiness is only asserted after the worker verifies its cache.
  prepare().then(async worker=>{if(complete(await ask(worker.active,'CHECK_OFFLINE')))ready();}).catch(()=>{status.textContent='Not saved for offline yet';});
  button.addEventListener('click',async()=>{
    button.disabled=true;status.textContent='Saving…';status.classList.remove('error');
    try{
      if(!complete(await ask((await prepare()).active,'SAVE_OFFLINE')))throw Error('Some app files are missing. Connect to the internet and try again.');
      ready();
      // Best effort only: persistence can be denied or later cleared by the user.
      if(navigator.storage&&navigator.storage.persist)navigator.storage.persist().catch(()=>{});
    }catch(error){status.textContent=`Not ready offline: ${error.message}`;status.classList.add('error');button.textContent='Save offline';}
    finally{button.disabled=false;}
  });
}
