// Tells the extension who is signed in on the Study desk website.
if(document.querySelector('meta[name="study-desk"]')){
 const tell=()=>{try{chrome.runtime.sendMessage({type:'site',who:localStorage.getItem('who'),key:localStorage.getItem('key')}).then(ok=>{
  if(ok)dispatchEvent(new Event('studydesk:extension'))}).catch(()=>{})}catch{}};
 addEventListener('studydesk:sync',tell);
 addEventListener('storage',e=>{if(e.key===null||e.key==='who'||e.key==='key')tell()});
 chrome.runtime.onMessage.addListener(m=>{if(m==='who')tell();if(m==='stop-timer')dispatchEvent(new Event('studydesk:stop'))});
 tell();
}