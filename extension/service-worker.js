const DEFAULT_SERVER='http://localhost:4000';
async function call(path,opt={}){const {server=DEFAULT_SERVER,who,key}=await chrome.storage.local.get(['server','who','key']);
 const r=await fetch(server+'/api/'+path,{...opt,signal:AbortSignal.timeout(10000),headers:{'Content-Type':'application/json','X-User':who,'X-Key':key||''}});
 if(!r.ok){const j=await r.json().catch(()=>({}));throw Error(j.error||'Error '+r.status)}return r.json()}
async function sync(){const {me}=await call('me');await chrome.storage.local.set({rules:me.whitelistRules,name:me.name,syncedAt:Date.now()})}
// everything saved about one person, dropped when the person or server changes
const PERSONAL=['rules','name','syncedAt','sentAt','sentFor','current','reason','error'];
async function siteSaid(who,origin,key){const s=await chrome.storage.local.get(['server','who']);
 if(origin!==(s.server||DEFAULT_SERVER))return false; // only trust the server you entered
 if((who||null)!==(s.who||null))await chrome.storage.local.remove(PERSONAL);
 await chrome.storage.local.set({server:origin,who:who||null,key:key||null,syncedAt:0});
 await run(false);
 return true;
}
// accepts "leetcode.com", "www.leetcode.com" or a pasted full address
const clean=d=>String(d).trim().toLowerCase().replace(/^[a-z]+:\/\//,'').split(/[/?#:]/)[0].replace(/^www\./,'');
// a random id for this browser, so the server can tell your browsers apart
async function clientId(){let {client}=await chrome.storage.local.get('client');
 if(!client){client=crypto.randomUUID();await chrome.storage.local.set({client})}return client}
// tell the server the moment study stops
async function stop(){const {sentFor}=await chrome.storage.local.get('sentFor');if(!sentFor)return;
 try{await call('timer/stop',{method:'POST',body:JSON.stringify({source:'extension',client:await clientId()})});await chrome.storage.local.remove('sentFor')}
 catch(e){await chrome.storage.local.set({error:'Sync failed: '+e.message})}}
// runs inside each frame of the tab. Small videos and silent looping backgrounds are ignored
function frameVideo(){
 // many embedded players hide their video inside a shadow root, so look in those too
 const find=root=>[...root.querySelectorAll('*')].flatMap(e=>[...(e.localName==='video'?[e]:[]),...(e.shadowRoot?find(e.shadowRoot):[])]);
 const v=find(document).filter(v=>v.clientWidth>=200&&v.clientHeight>=110&&!(v.muted&&v.loop));
 return v.some(v=>!v.paused&&!v.ended)?'playing':v.some(v=>v.played.length)?'paused':'none'}
async function videoState(tabId){try{const all=(await chrome.scripting.executeScript({target:{tabId,allFrames:true},func:frameVideo})).map(r=>r.result);
 return all.includes('playing')?'playing':all.includes('paused')?'paused':'none'}catch{return 'none'}}
async function run(fromPopup,away){const {who,paused,key}=await chrome.storage.local.get(['who','paused','key']);
 if(who&&!key)return chrome.storage.local.set({current:null,error:'Log in on the website',reason:null});
 if(!who)return chrome.storage.local.set({current:null,error:null,reason:'Choose your name on the website'});
 if(paused){await chrome.storage.local.set({current:null,reason:'Paused',error:null});return stop()}
 let online=true,error=null;const failed=e=>{online=false;error='Sync failed: '+e.message};
 const {syncedAt=0}=await chrome.storage.local.get('syncedAt');
 if(fromPopup||Date.now()-syncedAt>55000)await sync().catch(failed);
 const {rules=[]}=await chrome.storage.local.get('rules');let hit,reason,video=null;
 const idle=await chrome.idle.queryState(180);
 if(idle==='locked')reason='Screen is locked';
 else{const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
  const win=tab&&await chrome.windows.get(tab.windowId);
  const front=!away&&(win?.focused||fromPopup);
  if(!win)reason='Browser is not in front';
  else if(!tab.url?.startsWith('http'))reason='This page cannot be tracked';
  else{const host=clean(tab.url),title=(tab.title||'').toLowerCase();
   hit=[...rules].sort((a,b)=>(b.titleKeyword?1:0)-(a.titleKeyword?1:0)).find(r=>{const d=clean(r.domain);return d&&(host===d||host.endsWith('.'+d))&&(!r.titleKeyword||title.includes(r.titleKeyword.toLowerCase()))});
   if(!hit&&tab.status==='loading')return; // title may not be ready: decide when the page has loaded
   if(!hit)reason=!front?'Browser is not in front':rules.length?'No study rule matches '+host:'No study sites saved yet. Add them in the web app Settings.';
   else{video=tab.audible?'playing':await videoState(tab.id); // sound from the tab also means it is playing
    // a playing video counts even without mouse or keyboard; a paused one never counts
    // a playing video still counts while another app or the popup has focus
    if(!front&&video!=='playing'){hit=undefined;reason='Browser is not in front'}
    else if(video==='paused'){hit=undefined;reason='Video is paused'}
    else if(video==='none'&&idle!=='active'){hit=undefined;reason='Idle: no mouse or keyboard for 3 minutes'}}}
 }
 const last=await chrome.storage.local.get(['sentAt','sentFor']);
 if(hit&&!(online&&last.sentFor===hit.subjectLabel&&Date.now()-last.sentAt<30000))try{const r=await call('heartbeat',{method:'POST',body:JSON.stringify({subjectLabel:hit.subjectLabel,color:hit.color,client:await clientId(),timestamp:Date.now()})});online=true;error=null;
  if(r.ignored)reason='Website study timer is running, so it is counting instead';else await chrome.storage.local.set({sentAt:Date.now(),sentFor:hit.subjectLabel})}catch(e){failed(e)}
 await chrome.storage.local.set({current:hit?.subjectLabel||null,reason:reason||null,video,online,error});
 if(!hit)await stop();
}
// one task at a time, so a user change cannot overlap a check for the previous user
let queue=Promise.resolve();
const enqueue=task=>queue=queue.catch(()=>{}).then(task);
const beat=fromPopup=>enqueue(()=>run(fromPopup===true));
const ensure=()=>chrome.alarms.get('beat').then(a=>a||chrome.alarms.create('beat',{periodInMinutes:1}));
chrome.runtime.onInstalled.addListener(ensure);chrome.runtime.onStartup.addListener(ensure);
chrome.alarms.onAlarm.addListener(beat);chrome.tabs.onActivated.addListener(beat);chrome.idle.onStateChanged.addListener(beat);
chrome.tabs.onUpdated.addListener((id,change,tab)=>{if(tab.active&&(change.title||change.url||change.audible!==undefined||change.status==='complete'))beat()});
chrome.windows.onFocusChanged.addListener(w=>enqueue(()=>run(false,w===chrome.windows.WINDOW_ID_NONE)));
chrome.tabs.onRemoved.addListener(()=>beat());
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
 let job;
 if(m?.type==='site'){if(!sender.tab||sender.frameId!==0)return;job=enqueue(()=>siteSaid(m.who,new URL(sender.url).origin,m.key))}
 else if(m?.type==='video'){if(!sender.tab?.active)return;job=beat()}
 else job=beat(true);
 job.then(ok=>reply(ok!==false),()=>reply(false));return true});
ensure();