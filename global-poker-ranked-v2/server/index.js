const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const { makeDeck, cardText, evaluate, compareScore, HAND_NAMES } = require('./poker');

const PORT = Number(process.env.PORT || 3001);
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.error('Set JWT_SECRET to a random secret of at least 32 characters.');
  process.exit(1);
}
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = path.join(DATA_DIR, 'accounts.json');
let db = { users: [], friendships: [], ratings: {} };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) }; } catch {}
function saveDb() { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); }
const app = express();
app.use(cors({ origin: process.env.CLIENT_ORIGIN || '*'}));
app.use(express.json({ limit: '32kb' }));
app.get('/', (_q,res)=>res.json({name:'Global Poker Ranked API',version:2,status:'online'}));
app.get('/health', (_q,res)=>res.json({ok:true}));

function safeUser(u) {
  const r = db.ratings[u.id] || { rating:1000,wins:0,games:0 };
  return { id:u.id, username:u.username, rating:r.rating, wins:r.wins, games:r.games, tier:tier(r.rating) };
}
function tier(r) {
  if (r >= 2200) return 'Master';
  if (r >= 1900) return 'Diamond';
  if (r >= 1600) return 'Platinum';
  if (r >= 1300) return 'Gold';
  if (r >= 1100) return 'Silver';
  return 'Bronze';
}
function tokenFor(u) { return jwt.sign({ sub:u.id }, JWT_SECRET, { expiresIn:'30d' }); }
function auth(req,res,next) {
  const h=req.headers.authorization||'';
  try {
    const payload=jwt.verify(h.startsWith('Bearer ')?h.slice(7):'',JWT_SECRET);
    const user=db.users.find(x=>x.id===payload.sub);
    if(!user) return res.status(401).json({error:'Account not found'});
    req.user=user; next();
  } catch { return res.status(401).json({error:'Please log in again'}); }
}
function usernameOk(s) { return typeof s==='string' && /^[a-zA-Z0-9_]{3,18}$/.test(s); }

app.post('/auth/register', async (req,res)=>{
  const {username,password}=req.body||{};
  if(!usernameOk(username)) return res.status(400).json({error:'Username must be 3–18 letters, numbers or underscores.'});
  if(typeof password!=='string'||password.length<8||password.length>72) return res.status(400).json({error:'Password must be 8–72 characters.'});
  if(db.users.some(u=>u.username.toLowerCase()===username.toLowerCase())) return res.status(409).json({error:'Username is already taken.'});
  const u={id:crypto.randomUUID(),username,passwordHash:await bcrypt.hash(password,12),createdAt:new Date().toISOString()};
  db.users.push(u); db.ratings[u.id]={rating:1000,wins:0,games:0}; saveDb();
  res.status(201).json({token:tokenFor(u),user:safeUser(u)});
});
app.post('/auth/login', async (req,res)=>{
  const {username,password}=req.body||{};
  const u=db.users.find(x=>x.username.toLowerCase()===String(username||'').toLowerCase());
  if(!u||!await bcrypt.compare(String(password||''),u.passwordHash)) return res.status(401).json({error:'Incorrect username or password.'});
  res.json({token:tokenFor(u),user:safeUser(u)});
});
app.get('/me',auth,(req,res)=>res.json({user:safeUser(req.user)}));
app.get('/leaderboard',(_req,res)=>{
  res.json(db.users.map(u=>safeUser(u)).sort((a,b)=>b.rating-a.rating).slice(0,100).map((u,i)=>({...u,rank:i+1})));
});
app.get('/friends',auth,(req,res)=>{
  const ids=db.friendships.filter(f=>f.a===req.user.id||f.b===req.user.id).map(f=>f.a===req.user.id?f.b:f.a);
  res.json(ids.map(id=>db.users.find(u=>u.id===id)).filter(Boolean).map(safeUser));
});
app.post('/friends/request',auth,(req,res)=>{
  const username=String(req.body?.username||'');
  const target=db.users.find(u=>u.username.toLowerCase()===username.toLowerCase());
  if(!target) return res.status(404).json({error:'Player not found'});
  if(target.id===req.user.id) return res.status(400).json({error:'You cannot add yourself.'});
  const exists=db.friendships.some(f=>(f.a===req.user.id&&f.b===target.id)||(f.b===req.user.id&&f.a===target.id));
  if(exists) return res.status(409).json({error:'You are already friends.'});
  db.friendships.push({a:req.user.id,b:target.id,createdAt:new Date().toISOString()}); saveDb();
  res.status(201).json({friend:safeUser(target)});
});
app.delete('/friends/:id',auth,(req,res)=>{
  const before=db.friendships.length;
  db.friendships=db.friendships.filter(f=>!((f.a===req.user.id&&f.b===req.params.id)||(f.b===req.user.id&&f.a===req.params.id)));
  saveDb(); res.json({removed:before!==db.friendships.length});
});

const server=http.createServer(app);
const io=new Server(server,{cors:{origin:process.env.CLIENT_ORIGIN||'*',methods:['GET','POST']}});
io.use((socket,next)=>{
  try {
    const token=socket.handshake.auth?.token;
    const payload=jwt.verify(token,JWT_SECRET);
    const user=db.users.find(u=>u.id===payload.sub);
    if(!user) return next(new Error('Account not found'));
    socket.user=user; next();
  } catch { next(new Error('Authentication required')); }
});

const queue=[], games=new Map(), socketToGame=new Map(), rooms=new Map();
const START_CHIPS=1000, SB=10, BB=20;
function ratingFor(id) { return db.ratings[id]||(db.ratings[id]={rating:1000,wins:0,games:0}); }
function leaderboard() { return db.users.map(u=>safeUser(u)).sort((a,b)=>b.rating-a.rating).slice(0,20).map((p,i)=>({...p,rank:i+1})); }
function removeQueue(id) { const i=queue.findIndex(p=>p.socketId===id); if(i>=0) queue.splice(i,1); }
function totalPot(g) { return g.players.reduce((s,p)=>s+p.total,0); }
function actionable(g) { return g.players.filter(p=>!p.folded&&!p.allIn); }
function nextIndex(g,from) {
  for(let n=1;n<=g.players.length;n++){const i=(from+n)%g.players.length;if(!g.players[i].folded&&!g.players[i].allIn)return i;}
  return -1;
}
function snap(g,sid) {
  const me=g.players.find(p=>p.socketId===sid);
  return {id:g.id,roomCode:g.roomCode||null,phase:g.phase,board:g.board.map(cardText),pot:totalPot(g),currentBet:g.currentBet,minRaise:g.minRaise,
    turnSocketId:g.players[g.turn]?.socketId||null,yourCards:me?me.hole.map(cardText):[],
    players:g.players.map(p=>({socketId:p.socketId,name:p.name,rating:p.rating,chips:p.chips,bet:p.bet,folded:p.folded,allIn:p.allIn,dealer:p.dealer,isYou:p.socketId===sid})),
    message:g.message||'',results:g.results||null,yourRating:me?ratingFor(me.userId).rating:null};
}
function broadcast(g) { g.players.forEach(p=>io.to(p.socketId).emit('gameState',snap(g,p.socketId))); }
function tell(g,msg) { g.message=msg; broadcast(g); }
function post(p,n){const a=Math.min(n,p.chips);p.chips-=a;p.bet+=a;p.total+=a;if(p.chips===0)p.allIn=true;}
function startMatch(entries,roomCode=null) {
  const id=`match-${crypto.randomUUID()}`;
  const players=entries.map((e,i)=>({socketId:e.socketId,userId:e.userId,name:e.name,rating:ratingFor(e.userId).rating,chips:START_CHIPS,hole:[],folded:false,allIn:false,bet:0,total:0,acted:false,dealer:i===0}));
  const g={id,roomCode,players,deck:makeDeck(),board:[],phase:'preflop',currentBet:BB,minRaise:BB,turn:-1,message:'Cards dealt'};
  games.set(id,g); players.forEach(p=>socketToGame.set(p.socketId,id));
  for(let r=0;r<2;r++)players.forEach(p=>p.hole.push(g.deck.pop()));
  const sb=players.length===2?0:1, bb=players.length===2?1:2;
  post(players[sb],SB);post(players[bb],BB);g.turn=nextIndex(g,bb);tell(g,'Cards dealt. Good luck!');
  if(g.turn<0) advance(g);
}
function roundDone(g){
  const live = g.players.filter(p => !p.folded);
  if (live.length <= 1) return true;

  const a = actionable(g);
  if (a.length === 0) return true;

  // Only one player left who can act: the round is over only if
  // they've already matched the current bet (nothing left to respond to).
  if (a.length === 1) return a[0].bet >= g.currentBet;

  return a.every(p => p.acted && p.bet === g.currentBet);
}
function resetStreet(g){g.players.forEach(p=>{p.bet=0;p.acted=p.folded||p.allIn;});g.currentBet=0;g.minRaise=BB;}
function finish(g,ranked,msg){
  const old={};g.players.forEach(p=>old[p.userId]=ratingFor(p.userId).rating);
  const ordered=[...g.players].sort((a,b)=>b.chips-a.chips);
  g.players.forEach(p=>{
    const r=ratingFor(p.userId);r.games++;
    const opp=g.players.filter(x=>x!==p);const avg=opp.reduce((s,x)=>s+old[x.userId],0)/Math.max(1,opp.length);
    const expected=1/(1+Math.pow(10,(avg-old[p.userId])/400));
    const place=ordered.indexOf(p);const actual=place===0?1:place===1?0.35:0;
    r.rating=Math.max(100,Math.round(old[p.userId]+32*(actual-expected)));
    if(place===0)r.wins++;
  });
  saveDb();g.phase='complete';g.turn=-1;g.message=msg;
  g.results=ordered.map((p,i)=>({name:p.name,place:i+1,chips:p.chips,rating:ratingFor(p.userId).rating,change:ratingFor(p.userId).rating-old[p.userId],tier:tier(ratingFor(p.userId).rating)}));
  g.players.forEach(p=>{io.to(p.socketId).emit('gameState',snap(g,p.socketId));socketToGame.delete(p.socketId);});
  io.emit('leaderboardUpdate',leaderboard());
  setTimeout(()=>games.delete(g.id),60000);
}
function awardFold(g){const w=g.players.find(p=>!p.folded);w.chips+=totalPot(g);finish(g,[] ,`${w.name} wins by fold.`);}
function showdown(g){
  const contenders = g.players.filter(p => !p.folded);
  let pots = [];
  let prevLevel = 0;
  const sortedTotals = [...new Set(g.players.map(p => p.total))].sort((a,b)=>a-b);
  for (const level of sortedTotals) {
    if (level <= prevLevel) continue;
    const contributors = g.players.filter(p => p.total > prevLevel);
    const amount = contributors.length * (level - prevLevel);
    const eligible = contenders.filter(p => p.total >= level);
    if (amount > 0 && eligible.length > 0) {
      pots.push({ amount, eligible });
    }
    prevLevel = level;
  }
  let winnersText = [];
  for (const pot of pots) {
    const scored = pot.eligible.map(p => ({ p, score: evaluate([...p.hole, ...g.board]) }))
      .sort((a,b) => compareScore(b.score, a.score));
    const potWinners = scored.filter(x => compareScore(x.score, scored[0].score) === 0);
    const share = Math.floor(pot.amount / potWinners.length);
    const rem = pot.amount % potWinners.length;
    potWinners.forEach((w,i) => { w.p.chips += share + (i===0 ? rem : 0); });
    winnersText.push(`${potWinners.map(x=>x.p.name).join(', ')} win ${pot.amount} with ${HAND_NAMES[scored[0].score[0]]}`);
  }
  finish(g, [], winnersText.join(' | '));
}
function advance(g){
  if(g.players.filter(p=>!p.folded).length===1){awardFold(g);return;}
  if(g.board.length===5){showdown(g);return;}
  if(g.phase==='preflop'){g.deck.pop();g.board.push(g.deck.pop(),g.deck.pop(),g.deck.pop());g.phase='flop';}
  else if(g.phase==='flop'){g.deck.pop();g.board.push(g.deck.pop());g.phase='turn';}
  else if(g.phase==='turn'){g.deck.pop();g.board.push(g.deck.pop());g.phase='river';}
  resetStreet(g);g.turn=nextIndex(g,g.players.findIndex(p=>p.dealer));
  if(g.turn<0||actionable(g).length<=1){if(g.board.length<5){while(g.board.length<5){g.deck.pop();g.board.push(g.deck.pop());}}showdown(g);return;}
  tell(g,`${g.phase.toUpperCase()} dealt`);
}
function act(g,sid,a,amount){
  const p=g.players[g.turn];if(!p||p.socketId!==sid||g.phase==='complete')return;
  const call=Math.max(0,g.currentBet-p.bet),max=p.bet+p.chips;p.acted=true;
  if(a==='fold')p.folded=true;
  else if(a==='check'||a==='call'){const n=Math.min(call,p.chips);p.chips-=n;p.bet+=n;p.total+=n;if(!p.chips)p.allIn=true;}
  else if(a==='allin'){
    const n=p.chips,to=p.bet+n;p.chips=0;p.bet=to;p.total+=n;p.allIn=true;
    if(to>g.currentBet){const raise=to-g.currentBet;if(raise>=g.minRaise){g.minRaise=raise;g.players.forEach(q=>{if(q!==p&&!q.folded&&!q.allIn)q.acted=false;});}g.currentBet=to;}
  } else if(a==='raise'){
    const to=Math.floor(Number(amount));
    if(!Number.isFinite(to)||to<g.currentBet+g.minRaise||to>max){p.acted=false;io.to(sid).emit('errorMessage','Raise must meet the minimum and fit your stack.');return;}
    const n=to-p.bet;p.chips-=n;p.bet=to;p.total+=n;g.minRaise=to-g.currentBet;g.currentBet=to;
    g.players.forEach(q=>{if(q!==p&&!q.folded&&!q.allIn)q.acted=false;});
  } else return;
  if(g.players.filter(x=>!x.folded).length===1){awardFold(g);return;}
  if(roundDone(g)){advance(g);return;}
  g.turn=nextIndex(g,g.turn);if(g.turn<0){advance(g);return;}
  tell(g,`${p.name} ${a==='allin'?'went all-in':a+'ed'}.`);
}
function makeEntry(socket){const r=ratingFor(socket.user.id);return {socketId:socket.id,userId:socket.user.id,name:socket.user.username,rating:r.rating};}
function createRoom(socket){
  const code=crypto.randomBytes(3).toString('hex').toUpperCase();
  rooms.set(code,{host:socket.id,entries:[makeEntry(socket)],created:Date.now()});
  socket.emit('privateRoomCreated',{code});socket.emit('privateRoomStatus',{code,count:1});
}
function joinRoom(socket,code){
  const room=rooms.get(String(code||'').toUpperCase());
  if(!room){socket.emit('errorMessage','Room not found.');return;}
  if(room.entries.some(e=>e.userId===socket.user.id)){socket.emit('errorMessage','You are already in this room.');return;}
  if(room.entries.length>=6){socket.emit('errorMessage','Room is full (maximum 6 players).');return;}
  room.entries.push(makeEntry(socket));socket.emit('privateRoomStatus',{code:room.code||String(code).toUpperCase(),count:room.entries.length});
  room.entries.forEach(e=>io.to(e.socketId).emit('privateRoomStatus',{code:String(code).toUpperCase(),count:room.entries.length}));
}
io.on('connection',socket=>{
  socket.emit('connected',{socketId:socket.id});
  socket.on('joinRanked',()=>{
    if(socketToGame.has(socket.id)||queue.some(x=>x.socketId===socket.id))return;
    queue.push(makeEntry(socket));socket.emit('queueStatus',{queued:true,position:queue.length});
    if(queue.length>=2){const batch=queue.splice(0,Math.min(6,queue.length));startMatch(batch);}
  });
  socket.on('leaveQueue',()=>removeQueue(socket.id));
  socket.on('createPrivateRoom',()=>createRoom(socket));
  socket.on('joinPrivateRoom',code=>joinRoom(socket,code));
  socket.on('startPrivateRoom',code=>{
    const room=rooms.get(String(code||'').toUpperCase());
    if(!room||room.host!==socket.id){socket.emit('errorMessage','Only the room host can start this table.');return;}
    if(room.entries.length<2){socket.emit('errorMessage','At least two players are required.');return;}
    rooms.delete(String(code).toUpperCase());startMatch(room.entries,String(code).toUpperCase());
  });
  socket.on('action',({action,amount}={})=>{const g=games.get(socketToGame.get(socket.id));if(g)act(g,socket.id,action,amount);});
  socket.on('getLeaderboard',()=>socket.emit('leaderboard',leaderboard()));
  socket.on('disconnect',()=>{
    removeQueue(socket.id);
    for(const [code,room] of rooms){room.entries=room.entries.filter(e=>e.socketId!==socket.id);if(!room.entries.length)rooms.delete(code);}
    const g=games.get(socketToGame.get(socket.id));
    if(g&&g.phase!=='complete'){const p=g.players.find(x=>x.socketId===socket.id);if(p)p.folded=true;
      if(g.players.filter(x=>!x.folded).length===1)awardFold(g);
      else if(g.players[g.turn]?.socketId===socket.id){if(roundDone(g))advance(g);else{g.turn=nextIndex(g,g.turn);broadcast(g);}}
      socketToGame.delete(socket.id);
    }
  });
});
server.listen(PORT,'0.0.0.0',()=>console.log(`Global Poker Ranked v2 listening on ${PORT}`));