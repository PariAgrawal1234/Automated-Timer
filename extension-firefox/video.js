// Tells the extension the moment a video starts or stops, so it can check again.
for(const type of ['play','pause','ended','emptied'])
 document.addEventListener(type,e=>{if(e.target instanceof HTMLVideoElement)try{chrome.runtime.sendMessage({type:'video'}).catch(()=>{})}catch{}},true);
