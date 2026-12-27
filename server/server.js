import path from 'node:path';
import dns from 'node:dns';
import {randomUUID,randomBytes,scryptSync,timingSafeEqual} from 'node:crypto';
dns.setServers(['8.8.8.8', '1.1.1.1']);
import express from 'express'; import http from 'http'; import {Server} from 'socket.io';
import mongoose from 'mongoose';
const {MONGODB_URI,PORT=4000,RESET_TZ='Asia/Kolkata',NAMES='Me,Partner'}=process.env;
const ROOM='000000000000000000000001', IDS=['00000000000000000000000a','00000000000000000000000b'];
const {Schema,model}=mongoose, Id=Schema.Types.ObjectId, MIN=60000;
const User=model('User',new Schema({name:String,timezone:String,
 whitelistRules:[{_id:false,domain:String,titleKeyword:String,subjectLabel:String,color:String}]}));
const blockSchema=new Schema({userId:{type:Id,index:true},roomId:{type:Id,index:true},subjectLabel:String,color:String,
 startedAt:{type:Date,index:true},lastHeartbeatAt:Date,countedAt:Date,endedAt:Date,activeMinutes:Number,source:{type:String,enum:['extension','manual']},client:String,
 stopped:Boolean,
 overlappedWithPartner:{type:Boolean,default:false},overlapMinutes:{type:Number,default:0}});
blockSchema.index({userId:1,source:1,lastHeartbeatAt:-1});
blockSchema.index({roomId:1,endedAt:1});
const Block=model('StudyBlock',blockSchema);

// one shared login for both partners
const Login=model('Login',new Schema({_id:String,salt:String,hash:String,token:String,fails:{type:Number,default:0},lockedUntil:Date}));
const app=express(), server=http.createServer(app), io=new Server(server);
app.use(express.json({limit:'20kb'})); 
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-User, X-Key');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.static(path.join(import.meta.dirname, 'public')));
const wrap=f=>(req,res)=>f(req,res).catch(e=>res.status(400).json({error:e.message}));
const auth=(req,res,next)=>{const id=req.get('x-user'); if(!IDS.includes(id)) return res.status(400).json({error:'Choose who you are'}); req.u={id,room:ROOM}; next()};
const fail=m=>{throw new Error(m)};
// ---- login: a 4-letter code and a date
const secret=(code,date)=>{if(!/^[a-z]{4}$/i.test(code||'')||!/^\d{4}-\d{2}-\d{2}$/.test(date||'')) throw new Error('Enter a 4-letter code and a date'); return code.toLowerCase()+date};
const sealed=s=>{const salt=randomBytes(16).toString('hex'); return {salt,hash:scryptSync(s,salt,32).toString('hex'),token:randomBytes(32).toString('hex'),fails:0,lockedUntil:null}};
let token=null; // the current session key, shared by both partners
const valid=k=>!!token&&k===token;
app.get('/api/auth/status',wrap(async(req,res)=>res.json({isSet:!!await Login.exists({_id:'login'})})));
app.post('/api/auth/setup',wrap(async(req,res)=>{ // works only once
 const d=sealed(secret(req.body.code,req.body.date));
 await Login.create({_id:'login',...d}).catch(()=>{throw new Error('A login already exists. Refresh and log in.')});
 token=d.token; res.json({key:token});
}));
app.post('/api/auth/login',wrap(async(req,res)=>{
 const s=secret(req.body.code,req.body.date);
 // count the attempt before checking it, so parallel guesses cannot slip past the limit
 const l=await Login.findOneAndUpdate({_id:'login',$or:[{lockedUntil:null},{lockedUntil:{$lt:new Date()}}]},{$inc:{fails:1}},{new:true});
 if(!l) fail('Too many wrong tries. Wait 15 minutes.');
 if(l.fails>5){await Login.updateOne({_id:'login'},{fails:0,lockedUntil:new Date(Date.now()+15*MIN)}); fail('Too many wrong tries. Wait 15 minutes.');}
 if(!timingSafeEqual(scryptSync(s,l.salt,32),Buffer.from(l.hash,'hex'))) fail('Wrong code or date');
 await Login.updateOne({_id:'login'},{fails:0,lockedUntil:null}); token=l.token; res.json({key:l.token});
}));
// everything below needs the session key
app.use('/api',(req,res,next)=>valid(req.get('x-key'))?next():res.status(401).json({error:'Please log in'}));
app.put('/api/auth/change',wrap(async(req,res)=>{
 const d=sealed(secret(req.body.code,req.body.date));
 await Login.updateOne({_id:'login'},d); token=d.token; res.json({key:token}); io.disconnectSockets(true);
}));
app.get('/api/users',wrap(async(req,res)=>res.json(await User.find({_id:{$in:IDS}},'name').sort({_id:1}))));
app.get('/api/me',auth,wrap(async(req,res)=>{
 const me=await User.findById(req.u.id), partner=await User.findOne({_id:{$in:IDS,$ne:req.u.id}},'name');
 if(req.query.tz) await User.updateOne({_id:me._id},{timezone:String(req.query.tz)});
 res.json({me,partner});
}));
app.put('/api/me/whitelist',auth,wrap(async(req,res)=>{
 await User.updateOne({_id:req.u.id},{whitelistRules:req.body.rules},{runValidators:true}); res.json({ok:true});
}));

const GAP=2.5*MIN; // longest silence that still counts as continuous study
// add the time since the last signal to a running block
async function credit(b,now){
 const gap=now-b.lastHeartbeatAt; if(b.stopped||gap>GAP) return;
 const add=gap/MIN; b.activeMinutes+=add; b.lastHeartbeatAt=b.endedAt=now;
 const p=await Block.findOne({roomId:b.roomId,userId:{$ne:b.userId},source:'extension',stopped:{$ne:true},lastHeartbeatAt:{$gte:new Date(now-GAP)}});
 if(p){b.overlappedWithPartner=true; b.overlapMinutes+=add; await Block.updateOne({_id:p._id},{overlappedWithPartner:true});}
}
const live=new Map(), activity=new Map(), timers=new Map(), queues=new Map();
// one heartbeat or stop at a time per user, so the site and extension cannot create or count twice
const locked=f=>(req,res)=>{const id=req.u.id, next=(queues.get(id)||Promise.resolve()).then(()=>f(req,res)); queues.set(id,next.catch(()=>{})); return next};
async function status(userId){
 const b=await Block.findOne({userId,source:'extension'}).sort({lastHeartbeatAt:-1});
 const age=b?Date.now()-b.lastHeartbeatAt:Infinity;
 return {userId:String(userId),status:!b?.stopped&&age<=GAP?'studying':age<=15*MIN?'break':'offline',currentSubject:b?.subjectLabel,color:b?.color,sessionStartedAt:b?.startedAt,lastHeartbeatAt:b?.lastHeartbeatAt};
}
async function broadcast(room,userId){
 const s=await status(userId); if(live.get(s.userId)!==s.status+s.currentSubject){live.set(s.userId,s.status+s.currentSubject); io.to(room).emit('partner:status_update',s);}
}
app.post('/api/heartbeat',auth,wrap(locked(async(req,res)=>{
 const {subjectLabel,color}=req.body, {id,room}=req.u, now=new Date(); if(!subjectLabel) fail('subjectLabel required');
 activity.set(room,+now);
 if(req.body.timer) timers.set(id,+now+150000); else if(timers.get(id)>now) return res.json({ok:true,ignored:'timer'});
 let b=await Block.findOne({userId:id,source:'extension'}).sort({lastHeartbeatAt:-1});
 if(b&&!b.stopped){await credit(b,now); await b.save();}
 if(!b||b.stopped||b.subjectLabel!==subjectLabel||now-b.lastHeartbeatAt>GAP) b=new Block({userId:id,roomId:room,subjectLabel,color,startedAt:now,lastHeartbeatAt:now,endedAt:now,activeMinutes:0,source:'extension'});
 b.client=req.body.client; // the browser that signalled last owns the session
 await b.save(); await broadcast(room,id); io.to(room).emit('timeline:updated'); res.json({ok:true});
})));
app.post('/api/timer/stop',auth,wrap(locked(async(req,res)=>{
 const {id,room}=req.u;
 // the extension leaving a study tab must not stop the website's own timer
 if(req.body?.source==='extension'&&timers.get(id)>Date.now()) return res.json({ok:true,ignored:'timer'});
 timers.delete(id);
 const b=await Block.findOne({userId:id,source:'extension'}).sort({lastHeartbeatAt:-1});
 // a browser you just left must not stop the session another browser is now running
 if(req.body?.source==='extension'&&b?.client&&b.client!==req.body.client) return res.json({ok:true,ignored:'other browser'});
 if(b&&!b.stopped){await credit(b,new Date()); b.stopped=true; await b.save(); await broadcast(room,id); io.to(room).emit('timeline:updated');}
 res.json({ok:true});
})));
app.post('/api/sessions/manual',auth,wrap(async(req,res)=>{
 const s=new Date(req.body.start), e=new Date(req.body.end), mins=Math.round((e-s)/MIN);
 if(!(mins>0&&mins<=960)||e>Date.now()+MIN) fail('Pick a past time range of up to 16 hours');
 await Block.create({userId:req.u.id,roomId:req.u.room,subjectLabel:req.body.subjectLabel||'Offline study',color:'#34d399',startedAt:s,lastHeartbeatAt:e,endedAt:e,activeMinutes:mins,source:'manual'});
 io.to(req.u.room).emit('timeline:updated'); res.json({ok:true});
}));
app.get('/api/timeline/today',auth,wrap(async(req,res)=>{
 const since=new Date(req.query.since); // viewer's local midnight
 const blocks=await Block.find({roomId:req.u.room,endedAt:{$gte:since}}).sort({startedAt:1});
 const users=await User.find({_id:{$in:IDS}},'name');
 res.json({blocks,statuses:await Promise.all(users.map(u=>status(u._id)))});
}));
app.get('/api/insights',auth,wrap(async(req,res)=>{
 const days=req.query.range==='30d'?30:7, users=await User.find({_id:{$in:IDS}}), me=users.find(u=>u.id===req.u.id);
 users.sort((a,b)=>(b.id===me.id)-(a.id===me.id));
 const tz=me.timezone||RESET_TZ, day=d=>new Date(d).toLocaleDateString('en-CA',{timeZone:tz}), time=d=>new Date(d).toLocaleTimeString('en-US',{timeZone:tz,hour:'numeric',minute:'2-digit'});
 const hour=d=>+new Intl.DateTimeFormat('en-GB',{timeZone:tz,hour:'2-digit',hourCycle:'h23'}).format(d);
 const all=await Block.find({roomId:req.u.room,startedAt:{$gte:new Date(Date.now()-(Math.max(days,14)+1)*1440*MIN)}});
 const blocks=all.filter(b=>b.startedAt>=Date.now()-days*1440*MIN);
 const avg=a=>a.length?Math.round(a.reduce((x,y)=>x+y,0)/a.length):0;
 const agg=await Block.aggregate([{$match:{roomId:new mongoose.Types.ObjectId(req.u.room),startedAt:{$gte:new Date(Date.now()-days*1440*MIN)}}},{$group:{_id:{u:'$userId',s:'$subjectLabel'},m:{$sum:'$activeMinutes'},color:{$first:'$color'}}}]);
 const history=await Block.find({},'userId startedAt').lean();
 const dates=[...Array(days)].map((_,i)=>day(Date.now()-(days-1-i)*1440*MIN));
 const dur=m=>m>=60?`${m/60|0}h ${m%60}m`:`${m}m`;
 const people=users.map(u=>{
  const mine=blocks.filter(b=>String(b.userId)===u.id), rhythm=Array(24).fill(0), subjects=Object.fromEntries(agg.filter(x=>String(x._id.u)===u.id).map(x=>[x._id.s,{m:Math.round(x.m),color:x.color}]));
  for(const b of all.filter(b=>String(b.userId)===u.id&&b.startedAt>=Date.now()-14*1440*MIN)){
   const n=Math.max(1,Math.round((b.endedAt-b.startedAt)/MIN)); for(let i=0;i<n;i++) rhythm[hour(new Date(+b.startedAt+i*MIN))]+=b.activeMinutes/n/14; }
  const active=new Set(mine.map(b=>day(b.startedAt))).size, set=[...new Set(history.filter(b=>String(b.userId)===u.id).map(b=>day(b.startedAt)))].sort(); let streak=0,run=0,prev=0;
  for(const d of set){const t=Date.parse(d); run=t-prev===1440*MIN?run+1:1; prev=t; streak=Math.max(streak,run);}
  const daily=dates.map(d=>({d,m:Math.round(all.filter(b=>String(b.userId)===u.id&&day(b.startedAt)===d).reduce((t,b)=>t+b.activeMinutes,0))}));
  return {name:u.name,daily,rhythm,subjects,streak,avgBurst:avg(mine.map(b=>b.activeMinutes)),perDay:+(mine.length/(active||1)).toFixed(1)};
 });
 const total=Math.round(blocks.reduce((s,b)=>s+b.activeMinutes,0)), together=Math.round(blocks.reduce((s,b)=>s+b.overlapMinutes,0));
 const tl=avg(blocks.filter(b=>b.overlappedWithPartner).map(b=>b.activeMinutes)), sl=avg(blocks.filter(b=>!b.overlappedWithPartner&&b.source==='extension').map(b=>b.activeMinutes));
 const lift=tl&&sl?Math.round((tl/sl-1)*100):null;
 const windows=people[1]?people[0].rhythm.map((v,h)=>[h,Math.min(v,people[1].rhythm[h])]).filter(x=>x[1]>0).sort((a,b)=>b[1]-a[1]).slice(0,3).map(x=>x[0]):[];
 const insights=[], today=all.filter(b=>b.source==='extension'&&day(b.startedAt)===day(Date.now())), spans=[];
 for(const a of today.filter(b=>String(b.userId)===me.id)) for(const p of today.filter(b=>String(b.userId)!==me.id)){
  const s=Math.max(a.startedAt,p.startedAt), e=Math.min(a.endedAt,p.endedAt); if(e-s>=MIN) spans.push([s,e]); }
 const shared=Math.round(Math.max(0,...users.map(u=>today.filter(b=>String(b.userId)===u.id).reduce((t,b)=>t+b.overlapMinutes,0))));
 if(spans.length&&shared) insights.push(`Today you overlapped for ${dur(shared)} between ${time(Math.min(...spans.map(x=>x[0])))} and ${time(Math.max(...spans.map(x=>x[1])))}.`);
 if(lift!==null) insights.push(`Your sessions last ${Math.abs(lift)}% ${lift<0?'shorter':'longer'} when you're both live.`);
 if(windows.length) insights.push(`Your most natural overlap starts around ${windows[0]%12||12} ${windows[0]<12?'AM':'PM'}.`);
 if(total) insights.push(`Last ${days} days: ${dur(total)} studied, ${Math.round(together/total*100)}% of them together.`);
 if(people[1]) insights.push(`Average burst: ${people[0].name} ${people[0].avgBurst}m, ${people[1].name} ${people[1].avgBurst}m.`);
 res.json({people,windows,together,solo:total-together,lift,insights});
}));

const chats=new Map(), wipe=room=>{chats.delete(room); io.to(room).emit('chat:wiped')};
io.use((s,next)=>{if(!valid(s.handshake.auth.key)) return next(new Error('login')); const id=s.handshake.auth.who; if(!IDS.includes(id)) return next(new Error('unknown user')); s.u={id,room:ROOM}; next()});
io.on('connection',s=>{const {room,id}=s.u; s.join(room); s.emit('chat:history',chats.get(room)||[]);
 const list=()=>chats.get(room)||[];
 s.on('chat:send',(t,replyId)=>{const text=String(t).slice(0,1000).trim(); if(!text)return; const q=list().find(x=>x.id===replyId);
  const m={id:randomUUID(),from:id,text,at:Date.now(),reactions:{},reply:q&&{id:q.id,from:q.from,text:q.text.slice(0,80)}}; chats.set(room,[...list(),m].slice(-200)); activity.set(room,m.at); io.to(room).emit('chat:receive',m)});
 s.on('chat:react',(mid,e)=>{const m=list().find(x=>x.id===mid); if(!m||!['❤️','😂','👍','🥺'].includes(e))return;
  if(m.reactions[id]===e) delete m.reactions[id]; else m.reactions[id]=e; activity.set(room,Date.now()); io.to(room).emit('chat:update',m)});
 s.on('chat:unsend',mid=>{if(!list().some(x=>x.id===mid&&x.from===id))return; chats.set(room,list().filter(x=>x.id!==mid)); io.to(room).emit('chat:removed',mid);
  for(const m of list()) if(m.reply?.id===mid){m.reply.text='Message removed'; io.to(room).emit('chat:update',m)}});
 s.on('chat:typing',()=>s.to(room).emit('chat:typing'));
 s.on('chat:nudge',n=>{activity.set(room,Date.now()); s.to(room).emit('chat:nudge',String(n).slice(0,40))});
 s.on('chat:clear',()=>wipe(room));
});
const resetDay=()=>new Date(Date.now()-4*3600000).toLocaleDateString('en-CA',{timeZone:RESET_TZ}); let lastReset=resetDay();
setInterval(async()=>{ try{
 for(const u of await User.find({_id:{$in:IDS}})) await broadcast(ROOM,u._id);
 if(resetDay()!==lastReset){lastReset=resetDay(); [...chats.keys()].forEach(wipe);}
 for(const room of chats.keys()) if(Date.now()-activity.get(room)>120*MIN) wipe(room);
}catch(e){console.error(e.message)} },MIN);
await mongoose.connect(MONGODB_URI);
token=(await Login.findById('login'))?.token||null;
await User.collection.dropIndex('email_1').catch(() => {});
for(const [i,name] of NAMES.split(',').slice(0,2).entries()) await User.updateOne({_id:IDS[i]},{name:name.trim()},{upsert:true});
server.listen(Number(PORT), '0.0.0.0', () => console.log(`Listening on 0.0.0.0:${PORT}`));
