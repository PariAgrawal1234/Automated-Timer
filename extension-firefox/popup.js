const $=id=>document.getElementById(id);let note='';
// adds http:// if missing and drops any path
const base=()=>{const v=$('server').value.trim();try{return new URL(/^https?:\/\//i.test(v)?v:'http://'+v).origin}catch{return v}};
async function draw(){const s=await chrome.storage.local.get(null);
 document.body.className=s.who&&s.current&&!s.error&&!s.paused?'on':'';
 if(!s.who||s.error)$('setup').open=true;
 $('pause').textContent=s.paused?'Resume tracking':'Pause tracking';
 $('status').textContent=note||(!s.who?'Not signed in. Open the web app and choose your name.':s.error||[`Signed in as ${s.name||'?'}, ${(s.rules||[]).length} study sites`,s.reason||s.current||'',s.video?'Video detected: '+s.video:'',s.sentAt?'Last sent '+new Date(s.sentAt).toLocaleTimeString():'Nothing sent yet'].filter(Boolean).join('. '))}
$('connect').onclick=async()=>{const server=base(),old=await chrome.storage.local.get('server');$('server').value=server;
 if(server!==old.server)await chrome.storage.local.remove(['who','key','name','rules','syncedAt','sentAt','sentFor','current','reason','error']);
 await chrome.storage.local.set({server});
 // ask open website tabs who is signed in
 for(const t of await chrome.tabs.query({}))chrome.tabs.sendMessage(t.id,'who').catch(()=>{});
 note='Address saved. If your name does not appear, reload the web app tab.';draw()};
$('pause').onclick=async()=>{const {paused}=await chrome.storage.local.get('paused');await chrome.storage.local.set({paused:!paused});
 if(!paused)for(const t of await chrome.tabs.query({}))chrome.tabs.sendMessage(t.id,'stop-timer').catch(()=>{});await chrome.runtime.sendMessage('beat');draw()};
$('open').onclick=()=>chrome.tabs.create({url:base()});
chrome.storage.onChanged.addListener(()=>draw());
chrome.storage.local.get(['server','who']).then(async s=>{$('server').value=s.server||'http://localhost:4000';if(s.who)await chrome.runtime.sendMessage('beat').catch(()=>{});draw()});