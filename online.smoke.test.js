import { spawn } from 'node:child_process';
import http from 'node:http';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { matchmakingRatingWindow, findMatchmakingOpponent } from './online-realtime.mjs';

const port = 44000 + (process.pid % 10000);
const base = `http://127.0.0.1:${port}`;
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'chessforge-online-'));
let child = spawn(process.execPath, ['server.mjs'], { cwd: new URL('.', import.meta.url), env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), CHESSFORGE_DATA_DIR: dataDir }, stdio: 'inherit' });
const clients = new Set();
let testStage = 'startup';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
assert.equal(matchmakingRatingWindow(0), 150, 'rated matchmaking starts within a 150-point window');
assert.equal(matchmakingRatingWindow(10000), 250, 'rated matchmaking widens after a wait');
assert.equal(matchmakingRatingWindow(90000), 1000, 'rated matchmaking widening has a safe maximum');
const queuedPeer = { closed: false };
const farEntry = { peer: queuedPeer, rating: 1400, addedAt: 1000 };
assert.equal(findMatchmakingOpponent(1200, [farEntry], 1000, true), null, 'rated queue does not immediately pair a 200-point mismatch');
assert.equal(findMatchmakingOpponent(1200, [farEntry], 11000, true), farEntry, 'older rated queue widens enough to accept a 200-point mismatch');
const closerEntry = { peer: { closed: false }, rating: 1250, addedAt: 5000 };
assert.equal(findMatchmakingOpponent(1200, [farEntry, closerEntry], 11000, true), closerEntry, 'queue selects the closest eligible rated opponent');
assert.equal(findMatchmakingOpponent(1200, [farEntry], 1000, false), farEntry, 'casual matchmaking does not restrict by rating');
async function waitForHttp(url, timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { const res = await fetch(url); if (res.ok) return res; } catch {}
    await wait(100);
  }
  throw new Error(`Server did not become ready at ${url}`);
}
class Client {
  constructor(id, name, token = '') {
    this.id = id; this.name = name; this.token = token; this.messages = []; this.waiters = []; clients.add(this);
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`WebSocket ${id} timed out opening`)), 5000);
      this.ws.addEventListener('open', () => { clearTimeout(timer); this.ws.send(JSON.stringify({ type: 'hello', id, token, name })); resolve(); });
      this.ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`WebSocket ${id} failed`)); });
    });
    this.ws.addEventListener('message', event => {
      let message; try { message = JSON.parse(event.data); } catch { return; }
      if (message.type === 'welcome' && message.profile) { this.id = message.profile.id; this.token = message.profile.token; }
      this.messages.push(message);
      for (const waiter of [...this.waiters]) if (this.messages.length > waiter.after && waiter.predicate(message)) { this.waiters.splice(this.waiters.indexOf(waiter), 1); clearTimeout(waiter.timer); waiter.resolve(message); }
    });
    this.ws.addEventListener('close', () => {
      for (const waiter of this.waiters.splice(0)) { clearTimeout(waiter.timer); waiter.reject(new Error(`WebSocket ${id} closed while waiting`)); }
    });
  }
  send(type, payload = {}) { this.ws.send(JSON.stringify({ type, ...payload })); }
  waitFor(predicate, timeout = 5000, after = 0) {
    const existing = this.messages.slice(after).find(predicate); if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, reject, after, timer: setTimeout(() => { const i = this.waiters.indexOf(waiter); if (i >= 0) this.waiters.splice(i, 1); reject(new Error(`[${testStage}] Timed out waiting for message from ${this.id}; recent messages: ${this.messages.slice(-8).map(m => m.type + (m.code ? ':' + m.code : '') + (m.status ? ':' + m.status : '') + (Number.isInteger(m.moves?.length) ? ':moves=' + m.moves.length : '') + (m.yourSide ? ':side=' + m.yourSide : '') + (m.claimableDraw ? ':claimable' : '') + (m.message ? ':' + m.message : '')).join(' | ')}`)); }, timeout) };
      this.waiters.push(waiter);
    });
  }
  close() { try { this.ws.close(); } catch {} clients.delete(this); }
  async closeAndWait(timeout = 1800) {
    if (this.ws.readyState === WebSocket.CLOSED) { clients.delete(this); return; }
    await new Promise(resolve => {
      let finished = false;
      const done = () => { if (finished) return; finished = true; clearTimeout(timer); resolve(); };
      const timer = setTimeout(done, timeout);
      this.ws.addEventListener('close', done, { once: true });
      try { this.ws.close(); } catch { done(); }
    });
    clients.delete(this);
  }
}

class CookieWebSocketClient {
  constructor(cookie) {
    this.buffer=Buffer.alloc(0);this.handshake=false;this.messages=[];this.waiters=[];this.closed=false;
    this.socket=net.createConnection(port,'127.0.0.1');
    this.ready=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Cookie WebSocket handshake timed out')),5000);
      this.socket.once('connect',()=>{
        const key=crypto.randomBytes(16).toString('base64');
        this.socket.write([`GET /ws HTTP/1.1`,`Host: 127.0.0.1:${port}`,'Upgrade: websocket','Connection: Upgrade',`Sec-WebSocket-Key: ${key}`,'Sec-WebSocket-Version: 13',`Origin: ${base}`,`Cookie: ${cookie}`,'',''].join('\r\n'));
      });
      this.socket.on('data',chunk=>{
        this.buffer=Buffer.concat([this.buffer,chunk]);
        if(!this.handshake){const end=this.buffer.indexOf('\r\n\r\n');if(end<0)return;const header=this.buffer.subarray(0,end).toString();this.buffer=this.buffer.subarray(end+4);if(!header.includes('101 Switching Protocols')){clearTimeout(timer);reject(new Error(`Cookie WebSocket rejected: ${header}`));return;}this.handshake=true;clearTimeout(timer);resolve();}
        this.consumeFrames();
      });
      this.socket.once('error',error=>{clearTimeout(timer);reject(error);});
      this.socket.once('close',()=>{this.closed=true;for(const w of this.waiters.splice(0)){clearTimeout(w.timer);w.resolve({type:'closed'});}});
    });
  }
  consumeFrames(){
    while(this.buffer.length>=2){const first=this.buffer[0],second=this.buffer[1];let length=second&0x7f,offset=2;if(length===126){if(this.buffer.length<4)return;length=this.buffer.readUInt16BE(2);offset=4;}else if(length===127){if(this.buffer.length<10)return;length=Number(this.buffer.readBigUInt64BE(2));offset=10;}if(this.buffer.length<offset+length)return;const opcode=first&0x0f,payload=this.buffer.subarray(offset,offset+length);this.buffer=this.buffer.subarray(offset+length);if(opcode===1){let data;try{data=JSON.parse(payload.toString());}catch{continue;}this.messages.push(data);for(const w of [...this.waiters])if(w.predicate(data)){this.waiters.splice(this.waiters.indexOf(w),1);clearTimeout(w.timer);w.resolve(data);}}else if(opcode===8){this.closed=true;this.socket.end();for(const w of this.waiters.splice(0)){clearTimeout(w.timer);w.resolve({type:'closed'});}}else if(opcode===9)this.sendRaw(10,payload);}
  }
  sendRaw(opcode,payload){const body=Buffer.from(payload);const mask=crypto.randomBytes(4);let header;if(body.length<126)header=Buffer.from([0x80|opcode,0x80|body.length]);else{header=Buffer.alloc(4);header[0]=0x80|opcode;header[1]=0xfe;header.writeUInt16BE(body.length,2);}const masked=Buffer.from(body);for(let i=0;i<masked.length;i++)masked[i]^=mask[i&3];this.socket.write(Buffer.concat([header,mask,masked]));}
  send(type,payload={}){this.sendRaw(1,Buffer.from(JSON.stringify({type,...payload})));}
  waitFor(predicate,timeout=4000){const found=this.messages.find(predicate);if(found)return Promise.resolve(found);if(this.closed&&predicate({type:'closed'}))return Promise.resolve({type:'closed'});return new Promise(resolve=>{const waiter={predicate,resolve,timer:setTimeout(()=>{const index=this.waiters.indexOf(waiter);if(index>=0)this.waiters.splice(index,1);resolve({type:'timeout'});},timeout)};this.waiters.push(waiter);});}
  close(){try{this.sendRaw(8,Buffer.from([3,232]));}catch{}this.socket.end();}
}

const sameRoom = (client, status, moves, after = 0) => client.waitFor(m => m.type === 'room_state' && m.status === status && (moves === undefined || (m.moves?.length || 0) === moves), 5000, after);
try {
  testStage = 'health and setup';
  await waitForHttp(`${base}/api/health`);
  const health = await (await fetch(`${base}/api/online/health`)).json();
  assert.equal(health.ok, true, 'online service health endpoint responds');
  assert.equal((await fetch(base)).status, 200, 'combined website and multiplayer server serve the front end');
  const accountSignup = await fetch(`${base}/api/auth/register`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({username:'CookieAccount',password:'cookie-account-password-2026'}) });
  assert.equal(accountSignup.status,201,'a user can register before joining online multiplayer');
  const accountData = await accountSignup.json();
  const accountCookie = (accountSignup.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(accountCookie,'account registration issues an HttpOnly session cookie');
  const accountSocket = new CookieWebSocketClient(accountCookie);
  await accountSocket.ready;
  accountSocket.send('hello',{id:'forged-guest-profile-id',token:'not-a-valid-token',name:'Imposter'});
  const accountWelcome = await accountSocket.waitFor(m=>m.type==='welcome');
  assert.equal(accountWelcome.profile.id,accountData.user.playerId,'the HttpOnly account session binds WebSocket play to the account player ID');
  assert.equal(accountWelcome.profile.name,'CookieAccount','the account username becomes the online player name');
  assert.equal(accountWelcome.profile.account,true,'the server marks the profile as account-authenticated');
  assert.equal(accountWelcome.profile.token,null,'account players are not given portable guest impersonation tokens');
  const accountLogout = await fetch(`${base}/api/auth/logout`,{method:'POST',headers:{'Content-Type':'application/json',Cookie:accountCookie},body:'{}'});
  assert.equal(accountLogout.status,200,'account can sign out');
  accountSocket.send('create_room',{rated:true,timeControl:'300+3',color:'white'});
  const revokedSocketMessage = await accountSocket.waitFor(m=>m.type==='closed',1500);
  assert.equal(revokedSocketMessage.type,'closed','revoked account websocket sessions are closed on their next action');
  accountSocket.close();

  testStage = 'account deletion and live-room cleanup';
  const deleteSignup = await fetch(`${base}/api/auth/register`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({username:'DeleteOnline',password:'delete-online-account-2026'}) });
  assert.equal(deleteSignup.status,201,'account used for deletion integration test is created');
  const deleteCookie = (deleteSignup.headers.get('set-cookie') || '').split(';')[0];
  const deletePlayer = new CookieWebSocketClient(deleteCookie);
  await deletePlayer.ready; deletePlayer.send('hello',{name:'ShouldNotRemain'});
  const deleteWelcome = await deletePlayer.waitFor(m=>m.type==='welcome');
  const friendOfDeleted = new Client('friend-of-deleted-01','Friend');
  await friendOfDeleted.ready; await friendOfDeleted.waitFor(m=>m.type==='welcome');
  deletePlayer.send('create_room',{rated:true,timeControl:'300+3',color:'white'});
  const deleteWaiting = await deletePlayer.waitFor(m=>m.type==='room_state'&&m.status==='waiting');
  friendOfDeleted.send('join_room',{code:deleteWaiting.code});
  await Promise.all([deletePlayer.waitFor(m=>m.type==='room_state'&&m.status==='active'),friendOfDeleted.waitFor(m=>m.type==='room_state'&&m.status==='active')]);
  const deleteResponse = await fetch(`${base}/api/account/delete`,{method:'POST',headers:{'Content-Type':'application/json',Cookie:deleteCookie},body:JSON.stringify({password:'delete-online-account-2026'})});
  assert.equal(deleteResponse.status,200,'account deletion request succeeds with password confirmation');
  await friendOfDeleted.waitFor(m=>m.type==='left_room');
  const deletedSocketClosed = await deletePlayer.waitFor(m=>m.type==='closed',1500);
  assert.equal(deletedSocketClosed.type,'closed','account deletion closes the authenticated WebSocket');
  const onlineStore = JSON.parse(await fs.readFile(path.join(dataDir,'online-store.json'),'utf8'));
  assert.equal(onlineStore.players[deleteWelcome.profile.id],undefined,'account deletion removes the corresponding online rating identity');
  assert.ok(!onlineStore.rooms.some(room=>room.code===deleteWaiting.code),'account deletion removes unfinished rooms without awarding a game result');
  const usernameAvailableAgain = await fetch(`${base}/api/auth/username`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'DeleteOnline'})});
  assert.equal((await usernameAvailableAgain.json()).available,true,'deleted usernames become available again');
  deletePlayer.close(); await friendOfDeleted.closeAndWait();

  const alice = new Client('client-alice-001', 'Alice');
  await alice.ready; await alice.waitFor(m => m.type === 'welcome');
  assert.match(alice.token, /^[A-Za-z0-9_-]{40,}$/,'server issues a signed guest identity token');
  const impostor = new Client(alice.id, 'Impostor');
  await impostor.ready; await impostor.waitFor(m => m.type === 'welcome');
  assert.notEqual(impostor.id, alice.id, 'a client cannot impersonate a guest profile by copying only its public ID');
  impostor.close();
  testStage = 'private invite';
  alice.send('create_room', { rated: true, timeControl: '300+3', color: 'white' });
  const waiting = await sameRoom(alice, 'waiting');
  assert.equal(waiting.code.length, 6, 'private invite room creates a six-character code');

  const bob = new Client('client-bob-0001', 'Bob');
  await bob.ready; await bob.waitFor(m => m.type === 'welcome');
  bob.send('join_room', { code: waiting.code });
  const [aliceStarted, bobStarted] = await Promise.all([sameRoom(alice, 'active', 0), sameRoom(bob, 'active', 0)]);
  assert.equal(aliceStarted.yourSide, 'white', 'invite creator keeps their chosen color');
  assert.equal(bobStarted.yourSide, 'black', 'friend joins the opposite color');
  assert.equal(aliceStarted.timeControl, '300+3', 'clock control is synchronized by the server');
  const privateGallery = await (await fetch(`${base}/api/online/live`)).json();
  assert.ok(!privateGallery.games.some(game => game.code === waiting.code), 'private invite rooms are excluded from the public live gallery');
  const privateViewer = new Client('client-private-view-01', 'Private Viewer');
  await privateViewer.ready; await privateViewer.waitFor(m => m.type === 'welcome');
  const privateWatchAt = privateViewer.messages.length;
  privateViewer.send('watch_room', { code: waiting.code });
  const privateWatchDenied = await privateViewer.waitFor(m => m.type === 'error' && m.code === 'room_unavailable', 5000, privateWatchAt);
  assert.match(privateWatchDenied.message, /private|unavailable/i, 'spectators cannot watch a private room even when they know its invite code');
  await privateViewer.closeAndWait();

  testStage = 'private room code-based spectator access';
  const privateSpectatorHost=new Client('private-spectator-host1','Private Host');
  const privateSpectatorPlayer=new Client('private-spectator-player','Private Player');
  const privateSpectatorViewer=new Client('private-spectator-view1','Private Viewer');
  await Promise.all([privateSpectatorHost.ready,privateSpectatorPlayer.ready,privateSpectatorViewer.ready]);
  await Promise.all([privateSpectatorHost.waitFor(m=>m.type==='welcome'),privateSpectatorPlayer.waitFor(m=>m.type==='welcome'),privateSpectatorViewer.waitFor(m=>m.type==='welcome')]);
  privateSpectatorHost.send('create_room',{rated:false,timeControl:'300+3',color:'white',visibility:'private',spectatable:true});
  const privateSpectatorWaiting=await privateSpectatorHost.waitFor(m=>m.type==='room_state'&&m.status==='waiting');
  privateSpectatorPlayer.send('join_room',{code:privateSpectatorWaiting.code});
  await Promise.all([sameRoom(privateSpectatorHost,'active',0),sameRoom(privateSpectatorPlayer,'active',0)]);
  const privateLiveList=await (await fetch(`${base}/api/online/live`,{cache:'no-store'})).json();
  assert.ok(!privateLiveList.games.some(game=>game.code===privateSpectatorWaiting.code),'a private game remains hidden from public live-game discovery even when it allows code-based spectators');
  const privateOpenList=await (await fetch(`${base}/api/online/rooms`,{cache:'no-store'})).json();
  assert.ok(!privateOpenList.rooms.some(room=>room.code===privateSpectatorWaiting.code),'a private game never leaks into the public waiting-room directory');
  const privateJoinAttemptAt=privateSpectatorViewer.messages.length;
  privateSpectatorViewer.send('join_room',{code:privateSpectatorWaiting.code});
  const privateJoinDenied=await privateSpectatorViewer.waitFor(m=>m.type==='error'&&m.code==='room_already_started',5000,privateJoinAttemptAt);
  assert.match(privateJoinDenied.message,/already started/i,'joining an active room never silently puts a player into spectator mode');
  privateSpectatorViewer.send('watch_room',{code:privateSpectatorWaiting.code});
  const privateSpectatorState=await privateSpectatorViewer.waitFor(m=>m.type==='room_state'&&m.code===privateSpectatorWaiting.code&&m.viewerRole==='spectator');
  assert.equal(privateSpectatorState.visibility,'private','room code grants read-only viewing without making the private room public');
  assert.equal(privateSpectatorState.spectatable,true,'room state includes its spectator permission');
  privateSpectatorHost.send('resign');
  await Promise.all([sameRoom(privateSpectatorHost,'finished',0),sameRoom(privateSpectatorPlayer,'finished',0)]);
  await privateSpectatorViewer.waitFor(m=>m.type==='room_state'&&m.status==='finished');
  privateSpectatorViewer.send('leave_watch'); await privateSpectatorViewer.waitFor(m=>m.type==='left_room');
  await Promise.all([privateSpectatorHost.closeAndWait(),privateSpectatorPlayer.closeAndWait(),privateSpectatorViewer.closeAndWait()]);

  testStage = 'public room directory and join flow';
  const publicHost = new Client('public-room-host-01', 'Open Host');
  const publicJoiner = new Client('public-room-joiner-1', 'Open Joiner');
  const publicViewer = new Client('public-room-viewer-01', 'Open Viewer');
  await Promise.all([publicHost.ready, publicJoiner.ready, publicViewer.ready]);
  await Promise.all([publicHost.waitFor(m=>m.type==='welcome'),publicJoiner.waitFor(m=>m.type==='welcome'),publicViewer.waitFor(m=>m.type==='welcome')]);
  publicHost.send('create_room',{rated:false,timeControl:'300+3',color:'white',visibility:'public',spectatable:true});
  const publicWaiting=await publicHost.waitFor(m=>m.type==='room_state'&&m.status==='waiting');
  assert.equal(publicWaiting.visibility,'public','public-room visibility is returned in the authoritative room state');
  assert.equal(publicWaiting.spectatable,true,'room state preserves the host spectator preference');
  const roomDirectory=await (await fetch(`${base}/api/online/rooms`,{cache:'no-store'})).json();
  const listedRoom=roomDirectory.rooms.find(room=>room.code===publicWaiting.code);
  assert.ok(listedRoom,'new public waiting room appears in the dedicated open-room directory');
  assert.equal(listedRoom.host,'Open Host','directory includes the host display name');
  assert.equal(listedRoom.seatsTaken,1,'directory reports one occupied seat');
  assert.equal(listedRoom.spectatable,true,'directory indicates whether spectators may watch after the game starts');
  assert.ok(!roomDirectory.rooms.some(room=>room.code===waiting.code),'private invite room never appears in the public room directory');
  publicJoiner.send('join_room',{code:listedRoom.code});
  const [publicHostStarted,publicJoinerStarted]=await Promise.all([sameRoom(publicHost,'active',0),sameRoom(publicJoiner,'active',0)]);
  assert.equal(publicHostStarted.visibility,'public','public room visibility is retained after the second player joins');
  assert.equal(publicJoinerStarted.yourSide,'black','joining a listed public room assigns the open side');
  const roomDirectoryAfterJoin=await (await fetch(`${base}/api/online/rooms`,{cache:'no-store'})).json();
  assert.ok(!roomDirectoryAfterJoin.rooms.some(room=>room.code===listedRoom.code),'full public room disappears from the open-room directory');
  const livePublicGames=await (await fetch(`${base}/api/online/live`,{cache:'no-store'})).json();
  assert.ok(livePublicGames.games.some(game=>game.code===listedRoom.code),'public game appears in the live spectator gallery when allowed');
  publicViewer.send('watch_room',{code:listedRoom.code});
  const publicSpectatorState=await publicViewer.waitFor(m=>m.type==='room_state'&&m.code===listedRoom.code&&m.viewerRole==='spectator');
  assert.equal(publicSpectatorState.spectatorCount,1,'viewer joins public active room in read-only spectator mode');
  publicHost.send('resign');
  await Promise.all([sameRoom(publicHost,'finished',0),sameRoom(publicJoiner,'finished',0)]);
  await publicViewer.waitFor(m=>m.type==='room_state'&&m.status==='finished');
  publicViewer.send('leave_watch');
  await publicViewer.waitFor(m=>m.type==='left_room');
  await Promise.all([publicHost.closeAndWait(),publicJoiner.closeAndWait(),publicViewer.closeAndWait()]);

  testStage = 'opening moves and illegal move';
  alice.send('move', { uci: 'e2e4' });
  const afterE4 = await alice.waitFor(m => m.type === 'room_state' && m.moves?.length === 1);
  const bobAfterE4 = await bob.waitFor(m => m.type === 'room_state' && m.moves?.length === 1);
  assert.equal(afterE4.lastSan, 'e4', 'server accepts a legal White move and stores SAN');
  assert.equal(bobAfterE4.fen.split(' ')[1], 'b', 'the remote Black client receives the new authoritative position');

  bob.send('move', { uci: 'e7e4' });
  const illegal = await bob.waitFor(m => m.type === 'error' && m.code === 'illegal_move');
  assert.match(illegal.message, /not legal/, 'server rejects illegal moves');
  assert.equal((await (await fetch(`${base}/api/online/health`)).json()).activeRooms, 1, 'rejected moves do not end the game');

  testStage = 'agreed draw';
  // A legal reply and an agreed draw update both clients and the persistent result store.
  bob.send('move', { uci: 'e7e5' });
  await Promise.all([sameRoom(alice, 'active', 2), sameRoom(bob, 'active', 2)]);
  alice.send('offer_draw');
  await bob.waitFor(m => m.type === 'room_state' && m.drawOfferBy === 'white');
  bob.send('accept_draw');
  const [aliceDraw, bobDraw] = await Promise.all([sameRoom(alice, 'finished', 2), sameRoom(bob, 'finished', 2)]);
  assert.equal(aliceDraw.result, '1/2-1/2', 'draw agreement ends the match');
  assert.equal(bobDraw.ratingChange.white.change, 0, 'equal-rated agreed draw preserves White rating');

  testStage = 'rematch and draw claims';
  // Rematch flips colors and allows a server-checked threefold-repetition draw claim.
  const aliceBeforeRematch = alice.messages.length, bobBeforeRematch = bob.messages.length;
  alice.send('rematch'); bob.send('rematch');
  const [aliceRematch, bobRematch] = await Promise.all([sameRoom(alice, 'active', 0, aliceBeforeRematch), sameRoom(bob, 'active', 0, bobBeforeRematch)]);
  assert.equal(aliceRematch.yourSide, 'black', 'rematch swaps color assignments');
  assert.equal(bobRematch.yourSide, 'white', 'rematch swaps both seats');
  async function playOnlineMove(actor, other, uci, count) {
    const actorAfter = actor.messages.length, otherAfter = other.messages.length;
    actor.send('move', { uci });
    return Promise.all([sameRoom(actor, 'active', count, actorAfter), sameRoom(other, 'active', count, otherAfter)]);
  }
  const cycle = [['g1f3', bob], ['g8f6', alice], ['f3g1', bob], ['f6g8', alice]];
  let ply = 0;
  for (let repeat = 0; repeat < 2; repeat++) for (const [uci, actor] of cycle) { ply++; await playOnlineMove(actor, actor === alice ? bob : alice, uci, ply); }
  const repeatState = alice.messages.filter(m => m.type === 'room_state' && m.status === 'active').at(-1);
  const bobRepeatState = bob.messages.filter(m => m.type === 'room_state' && m.status === 'active').at(-1);
  assert.equal(repeatState.claimableDraw, false, 'the player who is not to move does not see a draw-claim action');
  assert.equal(bobRepeatState.claimableDraw, true, 'only the player whose turn it is receives a claimable threefold-repetition state');
  const wrongTurnAt = alice.messages.length;
  alice.send('claim_draw');
  const wrongTurnClaim = await alice.waitFor(m => m.type === 'error' && m.code === 'not_your_turn', 5000, wrongTurnAt);
  assert.match(wrongTurnClaim.message, /Only the player whose turn it is/, 'server rejects a draw claim from the player who is not to move');
  const aliceBeforeClaim = alice.messages.length, bobBeforeClaim = bob.messages.length;
  bob.send('claim_draw');
  const [aliceClaimDraw, bobClaimDraw] = await Promise.all([sameRoom(alice, 'finished', 8, aliceBeforeClaim), sameRoom(bob, 'finished', 8, bobBeforeClaim)]);
  assert.equal(aliceClaimDraw.result, '1/2-1/2', 'server accepts a valid threefold draw claim');
  assert.equal(bobClaimDraw.ratingChange.white.change, 0, 'claimed draw preserves the white rating');

  testStage = 'second rematch and resignation';
  // A second rematch proves votes are cleared; resignation updates both Elo values.
  const aliceBeforeSecondRematch = alice.messages.length, bobBeforeSecondRematch = bob.messages.length;
  alice.send('rematch'); bob.send('rematch');
  const [aliceSecondRematch, bobSecondRematch] = await Promise.all([sameRoom(alice, 'active', 0, aliceBeforeSecondRematch), sameRoom(bob, 'active', 0, bobBeforeSecondRematch)]);
  assert.equal(aliceSecondRematch.yourSide, 'white', 'second rematch swaps seats back');
  assert.equal(bobSecondRematch.yourSide, 'black', 'rematch voting resets after each game');
  const aliceBeforeResign = alice.messages.length, bobBeforeResign = bob.messages.length;
  bob.send('resign');
  const [aliceWin, bobLoss] = await Promise.all([sameRoom(alice, 'finished', 0, aliceBeforeResign), sameRoom(bob, 'finished', 0, bobBeforeResign)]);
  assert.equal(aliceWin.result, '1-0', 'resignation is recorded server-side');
  assert.equal(aliceWin.ratingChange.white.change, 16, 'rated win applies the expected Elo change to White');
  assert.equal(bobLoss.ratingChange.black.change, -16, 'rated loss applies the equal opposite Elo change to Black');

  testStage = 'private player game-history endpoint';
  const noHistoryIdentity = await fetch(`${base}/api/online/my-games`, { cache:'no-store' });
  assert.equal(noHistoryIdentity.status,401,'private game history refuses requests without an authenticated player identity');
  const aliceHistoryResponse = await fetch(`${base}/api/online/my-games`, { cache:'no-store', headers:{'X-ChessForge-Guest-Id':alice.id,'X-ChessForge-Guest-Token':alice.token} });
  assert.equal(aliceHistoryResponse.status,200,'a guest with the signed identity token can read their own game history');
  const aliceHistory = await aliceHistoryResponse.json();
  const aliceMoveGame = aliceHistory.matches.find(match => match.white === 'Alice' && match.black === 'Bob' && match.moves.some(move => move.san === 'e4'));
  assert.ok(aliceMoveGame,'personal history retains this player\'s recorded SAN move sequence');
  const aliceWinGame = aliceHistory.matches.find(match => match.white === 'Alice' && match.black === 'Bob' && match.myRatingChange === 16);
  assert.ok(aliceWinGame,'personal history includes this player\'s own Elo change');
  const bobHistoryResponse = await fetch(`${base}/api/online/my-games`, { cache:'no-store', headers:{'X-ChessForge-Guest-Id':bob.id,'X-ChessForge-Guest-Token':bob.token} });
  const bobHistory = await bobHistoryResponse.json();
  assert.ok(bobHistory.matches.some(match => match.white === 'Alice' && match.black === 'Bob' && match.myRatingChange === -16),'the opponent sees the same game with only their own rating change');
  const forgedHistoryResponse = await fetch(`${base}/api/online/my-games`, { cache:'no-store', headers:{'X-ChessForge-Guest-Id':alice.id,'X-ChessForge-Guest-Token':'invalid-guest-token'} });
  assert.equal(forgedHistoryResponse.status,401,'an invalid guest token cannot access another player\'s game history');

  testStage = 'quick matchmaking';
  // Separate clients enter the same queue and are paired on the server.
  const carol = new Client('client-carol-001', 'Carol');
  const dave = new Client('client-dave-0001', 'Dave');
  await Promise.all([carol.ready, dave.ready]);
  await Promise.all([carol.waitFor(m => m.type === 'welcome'), dave.waitFor(m => m.type === 'welcome')]);
  carol.send('queue', { rated: false, timeControl: '180+2', spectatable:true });
  const carolQueued = await carol.waitFor(m => m.type === 'queue_waiting');
  assert.equal(carolQueued.spectatable,true,'queue confirmation returns the spectator setting');
  dave.send('queue', { rated: false, timeControl: '180+2', spectatable:true });
  const [carolPair, davePair] = await Promise.all([sameRoom(carol, 'active', 0), sameRoom(dave, 'active', 0)]);
  assert.equal(carolPair.code, davePair.code, 'quick match pairs players into the same server room');
  assert.equal(carolPair.rated, false, 'casual queue matches do not change rating');
  assert.equal(carolPair.visibility, 'public', 'quick matches become public only when both players opt in');
  assert.equal(carolPair.spectatable, true, 'server confirms the shared spectator preference');
  assert.equal(carolPair.spectatorCount, 0, 'new public rooms start with no spectators');

  testStage = 'live gallery and spectator permissions';
  const liveResponse = await fetch(`${base}/api/online/live`);
  assert.equal(liveResponse.status, 200, 'live games endpoint is public and responds');
  const liveGames = await liveResponse.json();
  assert.ok(liveGames.games.some(game => game.code === carolPair.code), 'public quick match appears in the live games gallery');
  const eve = new Client('client-eve-00001', 'Eve');
  await eve.ready; await eve.waitFor(m => m.type === 'welcome');
  eve.send('watch_room', { code: carolPair.code });
  const eveWatching = await eve.waitFor(m => m.type === 'room_state' && m.viewerRole === 'spectator');
  assert.equal(eveWatching.yourSide, null, 'spectators do not receive a player seat');
  assert.equal(eveWatching.spectatorCount, 1, 'spectator count is reflected in room state');
  const eveMoveAt = eve.messages.length;
  eve.send('move', { uci:'e2e4' });
  const spectatorMoveDenied = await eve.waitFor(m => m.type === 'error' && m.code === 'spectator_read_only', 5000, eveMoveAt);
  assert.match(spectatorMoveDenied.message, /cannot move/i, 'spectator cannot submit chess moves');
  const eveControlAt=eve.messages.length; eve.send('resign');
  const spectatorControlDenied=await eve.waitFor(m=>m.type==='error'&&m.code==='spectator_read_only',5000,eveControlAt);
  assert.match(spectatorControlDenied.message,/cannot control/i,'spectator cannot resign or otherwise control the game');
  const invalidChatAt=eve.messages.length; eve.send('quick_chat',{text:'injected message'});
  await eve.waitFor(m=>m.type==='error'&&/approved quick-chat/i.test(m.message),5000,invalidChatAt);
  const eveChatAt = eve.messages.length;
  carol.send('quick_chat', { text:'Nice move!' });
  const chatForEve = await eve.waitFor(m => m.type === 'chat_message' && m.message?.text === 'Nice move!', 5000, eveChatAt);
  assert.equal(chatForEve.message.role, 'player', 'quick chat identifies player messages');
  const carolChatAt = carol.messages.length;
  eve.send('quick_chat', { text:'Good luck!' });
  const chatForCarol = await carol.waitFor(m => m.type === 'chat_message' && m.message?.text === 'Good luck!', 5000, carolChatAt);
  assert.equal(chatForCarol.message.role, 'spectator', 'spectators can send only approved quick reactions');
  const eveLeaveAt = eve.messages.length, carolSpectatorUpdateAt = carol.messages.length;
  eve.send('leave_watch');
  await eve.waitFor(m => m.type === 'left_room', 5000, eveLeaveAt);
  assert.equal((await carol.waitFor(m => m.type === 'room_state' && m.spectatorCount === 0, 5000, carolSpectatorUpdateAt)).spectatorCount, 0, 'spectator count decrements when a viewer leaves');

  testStage = 'quick matchmaking defaults private';
  const privateQueueHost = new Client('client-private-queue-01','Private Queue Host');
  const privateQueueJoiner = new Client('client-private-queue-02','Private Queue Joiner');
  await Promise.all([privateQueueHost.ready,privateQueueJoiner.ready]);
  await Promise.all([privateQueueHost.waitFor(m=>m.type==='welcome'),privateQueueJoiner.waitFor(m=>m.type==='welcome')]);
  privateQueueHost.send('queue',{rated:false,timeControl:'60+0'});
  const privateQueueWaiting = await privateQueueHost.waitFor(m=>m.type==='queue_waiting');
  assert.equal(privateQueueWaiting.spectatable,false,'quick-match queue defaults to private');
  privateQueueJoiner.send('queue',{rated:false,timeControl:'60+0'});
  const [privateQueueStarted,privateQueueOpponent] = await Promise.all([sameRoom(privateQueueHost,'active',0),sameRoom(privateQueueJoiner,'active',0)]);
  assert.equal(privateQueueStarted.visibility,'private','default quick-match games are private');
  const privateQueueGallery = await (await fetch(`${base}/api/online/live`,{cache:'no-store'})).json();
  assert.ok(!privateQueueGallery.games.some(game=>game.code===privateQueueStarted.code),'default quick-match games are not published in Live Games');
  privateQueueHost.send('resign');
  await Promise.all([sameRoom(privateQueueHost,'finished',0),sameRoom(privateQueueJoiner,'finished',0)]);
  await Promise.all([privateQueueHost.closeAndWait(),privateQueueJoiner.closeAndWait()]);

  testStage = 'Swiss tournament with standings and byes';
  const erin = new Client('client-erin-0001', 'Erin');
  const frank = new Client('client-frank-01', 'Frank');
  const grace = new Client('client-grace-01', 'Grace');
  await Promise.all([erin.ready,frank.ready,grace.ready]);
  await Promise.all([erin.waitFor(m=>m.type==='welcome'),frank.waitFor(m=>m.type==='welcome'),grace.waitFor(m=>m.type==='welcome')]);
  erin.send('create_tournament',{name:'Friday Club Cup',rounds:2,maxPlayers:4,timeControl:'60+0'});
  const tournamentCreated=await erin.waitFor(m=>m.type==='tournament_state'&&m.tournament?.status==='registration');
  const tournamentId=tournamentCreated.tournament.id;
  assert.match(tournamentId,/^T[A-Z2-9]{6}$/, 'tournament receives a short public event ID');
  frank.send('join_tournament',{id:tournamentId}); grace.send('join_tournament',{id:tournamentId});
  await erin.waitFor(m=>m.type==='tournament_state'&&m.tournament?.playerCount===3);
  const eventList=await (await fetch(`${base}/api/online/tournaments`)).json();
  assert.ok(eventList.tournaments.some(t=>t.id===tournamentId), 'open tournament appears in public club events');
  const frankBeforeHostAction=frank.messages.length;
  frank.send('start_tournament',{id:tournamentId});
  await frank.waitFor(m=>m.type==='error'&&/host/i.test(m.message),5000,frankBeforeHostAction);
  erin.send('start_tournament',{id:tournamentId});
  const firstRound=await erin.waitFor(m=>m.type==='tournament_state'&&m.tournament?.status==='round_active');
  assert.equal(firstRound.tournament.currentRound,1,'host starts Swiss round one');
  const firstMatches=firstRound.tournament.rounds[0].matches;
  assert.equal(firstMatches.filter(m=>m.isBye).length,1,'odd player count creates one bye');
  const firstBye=firstMatches.find(m=>m.isBye).white;
  const firstPair=firstMatches.find(m=>!m.isBye);
  assert.ok(firstPair.roomCode,'paired players receive a live tournament room');
  const eventSpectator = new Client('client-event-spectator-1', 'Event Viewer');
  await eventSpectator.ready; await eventSpectator.waitFor(m=>m.type==='welcome');
  const eventWatchAt=eventSpectator.messages.length;
  eventSpectator.send('watch_room',{code:firstPair.roomCode});
  const eventWatching=await eventSpectator.waitFor(m=>m.type==='room_state'&&m.viewerRole==='spectator',5000,eventWatchAt);
  assert.equal(eventWatching.tournamentId,tournamentId,'tournament pairings can be watched live without receiving a player seat');
  const tournamentLive=await (await fetch(`${base}/api/online/live`)).json();
  assert.ok(tournamentLive.games.some(g=>g.code===firstPair.roomCode&&g.tournamentId===tournamentId),'active tournament game appears in public live gallery');
  const eventLeaveAt=eventSpectator.messages.length;
  eventSpectator.send('leave_watch');
  await eventSpectator.waitFor(m=>m.type==='left_room',5000,eventLeaveAt);
  await eventSpectator.closeAndWait();
  const byId=new Map([[erin.id,erin],[frank.id,frank],[grace.id,grace]]);
  const firstWhite=byId.get(firstPair.white), firstBlack=byId.get(firstPair.black);
  await Promise.all([sameRoom(firstWhite,'active',0),sameRoom(firstBlack,'active',0)]);
  firstWhite.send('resign');
  await Promise.all([sameRoom(firstWhite,'finished',0),sameRoom(firstBlack,'finished',0)]);
  const roundOneComplete=await erin.waitFor(m=>m.type==='tournament_state'&&m.tournament?.status==='round_complete');
  assert.equal(roundOneComplete.tournament.standings.reduce((n,p)=>n+p.score,0),2,'round points include one match point and one bye point');
  const byePlayer=roundOneComplete.tournament.standings.find(p=>p.id===firstBye);
  assert.equal(byePlayer.byes,1,'bye is recorded in player standings');
  erin.send('advance_tournament',{id:tournamentId});
  const secondRound=await erin.waitFor(m=>m.type==='tournament_state'&&m.tournament?.currentRound===2&&m.tournament?.status==='round_active');
  const secondMatches=secondRound.tournament.rounds[1].matches;
  assert.equal(secondMatches.filter(m=>m.isBye).length,1,'second odd-player round also contains one bye');
  assert.notEqual(secondMatches.find(m=>m.isBye).white,firstBye,'Swiss pairing avoids giving the same player a second bye when possible');
  const secondPair=secondMatches.find(m=>!m.isBye);
  const secondWhite=byId.get(secondPair.white), secondBlack=byId.get(secondPair.black);
  await Promise.all([sameRoom(secondWhite,'active',0),sameRoom(secondBlack,'active',0)]);
  secondBlack.send('resign');
  await Promise.all([sameRoom(secondWhite,'finished',0),sameRoom(secondBlack,'finished',0)]);
  const tournamentFinished=await erin.waitFor(m=>m.type==='tournament_state'&&m.tournament?.status==='finished');
  assert.equal(tournamentFinished.tournament.currentRound,2,'event finishes after all planned rounds finish');
  assert.equal(tournamentFinished.tournament.standings.length,3,'final standings include every registered player');

  testStage = 'disconnect and reconnect';
  // Reconnect pauses clocks and resumes the same room when the player reconnects.
  const previousCode = carolPair.code;
  const previousSide = carolPair.yourSide;
  testStage = 'waiting for disconnect pause';
  await dave.closeAndWait();
  const carolPaused = await carol.waitFor(m => m.type === 'room_state' && m.status === 'paused');
  const carolPausedAt = carol.messages.indexOf(carolPaused) + 1;
  const daveAgain = new Client(dave.id, 'Dave', dave.token);
  await daveAgain.ready; await daveAgain.waitFor(m => m.type === 'welcome');
  // Capture the index before the reconnecting client joins. Its room_state can
  // arrive in the same event turn as welcome, before the test continuation runs.
  const [carolResumed, daveResumed] = await Promise.all([sameRoom(carol, 'active', 0, carolPausedAt), sameRoom(daveAgain, 'active', 0)]);
  assert.equal(carolResumed.code, previousCode, 'existing player reconnect resumes the same room');
  assert.equal(daveResumed.yourSide, previousSide === 'white' ? 'black' : 'white', 'reconnected player keeps their assigned color');

  testStage = 'persist records and restart';
  // A public room waiting for its second player survives a restart, but is not discoverable while its host is offline.
  const openRoomHost = new Client('persistent-open-room-host','Persistent Room Host');
  await openRoomHost.ready; await openRoomHost.waitFor(m=>m.type==='welcome');
  openRoomHost.send('create_room',{rated:false,timeControl:'300+3',color:'black',visibility:'public',spectatable:true});
  const persistentWaitingRoom = await openRoomHost.waitFor(m=>m.type==='room_state'&&m.status==='waiting');
  const beforeRestartRoomList = await (await fetch(`${base}/api/online/rooms`)).json();
  assert.ok(beforeRestartRoomList.rooms.some(room=>room.code===persistentWaitingRoom.code),'public waiting room is discoverable while its creator is online');
  // Ratings, active games, and waiting rooms survive a server restart when the configured data directory is persistent.
  await Promise.all([alice, bob, carol, daveAgain, eve, erin, frank, grace, openRoomHost].map(client => client.closeAndWait()));
  await wait(100);
  const leaderboardResponse = await fetch(`${base}/api/online/leaderboard?limit=20`);
  assert.equal(leaderboardResponse.status, 200);
  const leaderboard = await leaderboardResponse.json();
  const aliceRank = leaderboard.leaderboard.find(p => p.name === 'Alice');
  assert.equal(aliceRank.rating, 1216, 'server leaderboard stores rated profile Elo');
  assert.ok(leaderboard.matches.some(m => m.white === 'Alice' && m.black === 'Bob' && m.result === '1-0'), 'server stores online rated match history');
  const diskStore = JSON.parse(await fs.readFile(path.join(dataDir, 'online-store.json'), 'utf8'));
  assert.ok(diskStore.players[alice.id], 'online profile persists in server storage');
  assert.ok(Array.isArray(diskStore.matches), 'online match history persists in server storage');
  assert.ok(Array.isArray(diskStore.tournaments) && diskStore.tournaments.some(t=>t.id===tournamentId && t.status==='finished'), 'Swiss tournament state and final standings persist on disk');
  assert.ok(diskStore.rooms.some(room=>room.code===persistentWaitingRoom.code&&room.status==='waiting'&&room.visibility==='public'),'unmatched public waiting room is persisted for reconnect after restart');
  assert.ok(await fs.readFile(path.join(dataDir, 'guest-secret.key')), 'guest signing secret persists alongside online data');
  console.log('Online multiplayer tests passed: signed identities, private and public invite rooms, public-room discovery and joining, legal moves, clocks, Elo, matchmaking, reconnect, spectators, read-only permissions, safe quick chat, live gallery, private-room spectator denial, code-based private spectating, public-room spectator admission, waiting-room persistence across restart, Swiss tournament registration, public tournament spectating, host permissions, pairings, byes, round results, standings, and persistent profiles.');

  // Restart the server with the same data directory and prove the signed guest profile survives.
  alice.close(); bob.close();
  child.kill();
  await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', resolve); });
  child = spawn(process.execPath, ['server.mjs'], { cwd: new URL('.', import.meta.url), env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), CHESSFORGE_DATA_DIR: dataDir }, stdio: 'inherit' });
  await waitForHttp(`${base}/api/health`);
  testStage = 'restore public waiting room';
  const restoredOpenRoomHost = new Client(openRoomHost.id,'Persistent Room Host',openRoomHost.token);
  await restoredOpenRoomHost.ready; await restoredOpenRoomHost.waitFor(m=>m.type==='welcome');
  const restoredWaiting = await sameRoom(restoredOpenRoomHost,'waiting',0);
  assert.equal(restoredWaiting.code,persistentWaitingRoom.code,'public waiting-room invite code survives restart');
  const restoredOpenRoomList = await (await fetch(`${base}/api/online/rooms`)).json();
  assert.ok(restoredOpenRoomList.rooms.some(room=>room.code===persistentWaitingRoom.code),'restored public room reappears after its owner reconnects');
  const restoredOpenRoomJoiner = new Client('persistent-open-room-joiner','Persistent Room Joiner');
  await restoredOpenRoomJoiner.ready; await restoredOpenRoomJoiner.waitFor(m=>m.type==='welcome');
  restoredOpenRoomJoiner.send('join_room',{code:persistentWaitingRoom.code});
  await Promise.all([sameRoom(restoredOpenRoomHost,'active',0),sameRoom(restoredOpenRoomJoiner,'active',0)]);
  restoredOpenRoomHost.send('resign');
  await Promise.all([sameRoom(restoredOpenRoomHost,'finished',0),sameRoom(restoredOpenRoomJoiner,'finished',0)]);
  await Promise.all([restoredOpenRoomHost.closeAndWait(),restoredOpenRoomJoiner.closeAndWait()]);
  testStage = 'restore active room';
  const restoredCarol = new Client(carol.id, 'Carol', carol.token);
  await restoredCarol.ready; await restoredCarol.waitFor(m => m.type === 'welcome');
  const pausedAfterRestart = await sameRoom(restoredCarol, 'paused', 0);
  assert.equal(pausedAfterRestart.code, previousCode, 'server restart restores the in-progress room as paused');
  const restoredCarolPausedAt = restoredCarol.messages.length;
  const restoredDave = new Client(daveAgain.id, 'Dave', daveAgain.token);
  await restoredDave.ready; await restoredDave.waitFor(m => m.type === 'welcome');
  const [carolLiveAgain, daveLiveAgain] = await Promise.all([sameRoom(restoredCarol, 'active', 0, restoredCarolPausedAt), sameRoom(restoredDave, 'active', 0)]);
  assert.equal(carolLiveAgain.code, previousCode, 'both players can resume the same game after server restart');
  assert.equal(daveLiveAgain.yourSide, daveAgain.messages.filter(m => m.type === 'room_state' && m.code === previousCode).at(-1)?.yourSide || daveResumed.yourSide, 'restarted match preserves the same seat assignment');
  testStage = 'restore signed profile';
  const restored = new Client(alice.id, 'Alice', alice.token);
  await restored.ready;
  const restoredWelcome = await restored.waitFor(m => m.type === 'welcome');
  assert.equal(restoredWelcome.profile.rating, 1216, 'server restart preserves guest rating and verifies the saved guest token');
  restored.close(); restoredCarol.close(); restoredDave.close();
  console.log('Restart persistence test passed: signed guest identity, Elo rating, active game state, clocks, and player seats restore after a server restart.');
} finally {
  for (const client of clients) client.close();
  child.kill();
  await new Promise(resolve => { if (child.exitCode !== null) resolve(); else { child.once('exit', resolve); setTimeout(resolve, 1500).unref(); } });
  await fs.rm(dataDir, { recursive: true, force: true });
}
