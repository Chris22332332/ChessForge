import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  initialState, parseFen, toFen, findLegalMove, applyMove, moveSan,
  moveToUci, getGameStatus
} from './engine.js';

const MAX_FRAME = 24 * 1024;
const ROOM_TTL_MS = 24 * 60 * 60 * 1000;
const RECONNECT_GRACE_MS = 90 * 1000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TIME_CONTROLS = new Set(['60+0', '180+2', '300+3', '600+5', '900+10', '1800+10']);
const QUICK_CHAT = Object.freeze(['Good luck!', 'Nice move!', 'Well played.', 'Interesting position.', 'Thanks!', 'Good game!', 'Rematch?', 'I need a moment.']);
const MAX_SPECTATORS_PER_ROOM = 80;
const MAX_TOURNAMENT_PLAYERS = 32;

// Rated quick matches begin near a player's current rating and widen as they wait.
export function matchmakingRatingWindow(waitMs = 0) {
  const waited = Math.max(0, Number(waitMs) || 0);
  return Math.min(1000, 150 + Math.floor(waited / 10000) * 100);
}

export function findMatchmakingOpponent(myRating, entries, now = Date.now(), rated = true) {
  const rating = Number(myRating) || 1200;
  return (Array.isArray(entries) ? entries : [])
    .map(entry => ({ entry, difference: Math.abs(rating - (Number(entry.rating) || 1200)), window: rated ? matchmakingRatingWindow(now - Number(entry.addedAt || now)) : Infinity }))
    .filter(item => item.entry?.peer && !item.entry.peer.closed && item.difference <= item.window)
    .sort((a, b) => a.difference - b.difference || Number(a.entry.addedAt || 0) - Number(b.entry.addedAt || 0))[0]?.entry || null;
}

function safeName(value) {
  const cleaned = String(value || '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
  return cleaned || 'Guest';
}
function makeCode() {
  let code = '';
  for (let i = 0; i < 6; i++) code += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return code;
}
function frame(opcode, payload = Buffer.alloc(0)) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  let header;
  if (body.length < 126) {
    header = Buffer.from([0x80 | opcode, body.length]);
  } else if (body.length <= 0xffff) {
    header = Buffer.alloc(4); header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(body.length, 2);
  } else {
    header = Buffer.alloc(10); header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(body.length), 2);
  }
  return Buffer.concat([header, body]);
}

class WebSocketPeer {
  constructor(socket, head) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    this.alive = true;
    this.messageHandlers = new Set();
    this.closeHandlers = new Set();
    this.fragment = null;
    socket.setNoDelay(true);
    socket.on('data', chunk => this.consume(chunk));
    socket.on('error', () => this.finish());
    socket.on('close', () => this.finish());
    if (head?.length) this.consume(head);
  }
  onMessage(fn) { this.messageHandlers.add(fn); }
  onClose(fn) { this.closeHandlers.add(fn); }
  send(data) {
    if (this.closed || this.socket.destroyed) return false;
    const body = Buffer.from(JSON.stringify(data));
    if (body.length > MAX_FRAME) return false;
    return this.socket.write(frame(1, body));
  }
  ping() {
    if (!this.closed && !this.socket.destroyed) this.socket.write(frame(9, Buffer.from('cf')));
  }
  close(code = 1000, reason = 'Closed') {
    if (this.closed) return;
    const text = Buffer.from(String(reason).slice(0, 90));
    const body = Buffer.alloc(2 + text.length); body.writeUInt16BE(code, 0); text.copy(body, 2);
    try { this.socket.write(frame(8, body)); } catch {}
    this.socket.end(); this.finish();
  }
  terminate() { if (!this.closed) this.socket.destroy(); this.finish(); }
  finish() {
    if (this.closed) return;
    this.closed = true;
    for (const fn of this.closeHandlers) { try { fn(); } catch {} }
    this.messageHandlers.clear(); this.closeHandlers.clear();
  }
  consume(chunk) {
    if (this.closed) return;
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    if (this.buffer.length > MAX_FRAME + 14) return this.close(1009, 'Message too large');
    while (this.buffer.length >= 2) {
      const a = this.buffer[0], b = this.buffer[1];
      const fin = Boolean(a & 0x80), opcode = a & 0x0f, masked = Boolean(b & 0x80);
      if ((a & 0x70) !== 0 || !masked) return this.close(1002, 'Invalid client frame');
      let length = b & 0x7f, offset = 2;
      if (length === 126) { if (this.buffer.length < 4) return; length = this.buffer.readUInt16BE(2); offset = 4; }
      else if (length === 127) {
        if (this.buffer.length < 10) return;
        const large = this.buffer.readBigUInt64BE(2); if (large > BigInt(MAX_FRAME)) return this.close(1009, 'Message too large');
        length = Number(large); offset = 10;
      }
      if (length > MAX_FRAME) return this.close(1009, 'Message too large');
      const control = opcode >= 8;
      if (control && (!fin || length > 125)) return this.close(1002, 'Invalid control frame');
      if (this.buffer.length < offset + 4 + length) return;
      const mask = this.buffer.subarray(offset, offset + 4); offset += 4;
      const payload = Buffer.from(this.buffer.subarray(offset, offset + length));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      this.buffer = this.buffer.subarray(offset + length);
      if (opcode === 8) { this.close(1000, 'Peer closed'); return; }
      if (opcode === 9) { this.socket.write(frame(10, payload)); continue; }
      if (opcode === 10) { this.alive = true; continue; }
      if (opcode !== 1 || !fin) return this.close(1003, 'Only complete text messages are supported');
      const text = payload.toString('utf8');
      for (const fn of this.messageHandlers) { try { fn(text); } catch {} }
    }
  }
}

export async function attachOnlineMultiplayer(server, options = {}) {
  const root = options.root || process.cwd();
  const dataDir = options.dataDir || process.env.CHESSFORGE_DATA_DIR || path.join(root, 'data');
  const dataFile = path.join(dataDir, 'online-store.json');
  const players = new Map();
  const rooms = new Map();
  const peers = new Set();
  const peerByPlayer = new Map();
  const queues = new Map();
  const spectatorsByRoom = new Map();
  const tournaments = new Map();
  const serviceStore = { matches: [] };
  let saveChain = Promise.resolve();
  let loaded = false;
  let authSecret = null;

  function guestToken(id) { return crypto.createHmac('sha256', authSecret).update(id).digest('base64url'); }
  function validGuestToken(id, token) {
    if (!id || typeof token !== 'string') return false;
    const expected = Buffer.from(guestToken(id));
    const actual = Buffer.from(token);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  }

  function serializeRoom(room) {
    const now = Date.now();
    const clocks = { ...room.clocks };
    if (room.status === 'active' && room.turnStartedAt) {
      const side = room.position.turn === 1 ? 'white' : 'black';
      clocks[side] = Math.max(0, clocks[side] - (now - room.turnStartedAt));
    }
    return {
      code: room.code, seats: room.seats, rated: room.rated, status: room.status, visibility: room.visibility === 'public' ? 'public' : 'private', spectatable: room.spectatable !== false, tournamentId: room.tournamentId || null, tournamentRound: room.tournamentRound || null,
      baseMs: room.baseMs, incrementMs: room.incrementMs, clocks,
      fen: toFen(room.position), historyFens: room.history.map(toFen), moves: room.moves,
      lastMove: room.lastMove, lastSan: room.lastSan, drawOfferBy: room.drawOfferBy,
      result: room.result, resultTitle: room.resultTitle, createdAt: room.createdAt,
      updatedAt: now, turnStartedAt: null, waitingColor: room.waitingColor || 'white'
    };
  }
  async function persist() {
    const payload = JSON.stringify({ version: 2, players: Object.fromEntries(players), tournaments: [...tournaments.values()].slice(-50), rooms: [...rooms.values()].filter(r => r.status !== 'finished' || Date.now() - r.updatedAt < 7 * 86400000).slice(-150).map(serializeRoom), matches: serviceStore.matches.slice(0, 300) });
    saveChain = saveChain.then(async () => {
      await fs.mkdir(dataDir, { recursive: true });
      const temp = `${dataFile}.${process.pid}.tmp`;
      await fs.writeFile(temp, payload, 'utf8');
      await fs.rename(temp, dataFile);
    }).catch(error => console.error('[online] Could not save online store:', error.message));
    return saveChain;
  }
  async function init() {
    await fs.mkdir(dataDir, { recursive: true });
    if (process.env.CHESSFORGE_GUEST_SECRET) authSecret = crypto.createHash('sha256').update(process.env.CHESSFORGE_GUEST_SECRET).digest();
    else {
      const secretFile = path.join(dataDir, 'guest-secret.key');
      try { authSecret = await fs.readFile(secretFile); }
      catch {
        authSecret = crypto.randomBytes(32);
        try { await fs.writeFile(secretFile, authSecret, { flag: 'wx', mode: 0o600 }); }
        catch (error) { if (error.code === 'EEXIST') authSecret = await fs.readFile(secretFile); else throw error; }
      }
    }
    try {
      const raw = JSON.parse(await fs.readFile(dataFile, 'utf8'));
      serviceStore.matches = Array.isArray(raw.matches) ? raw.matches.slice(0, 300) : [];
      for (const stored of (Array.isArray(raw.tournaments) ? raw.tournaments : []).slice(-50)) {
        if (!stored || !/^T[A-Z2-9]{6}$/.test(stored.id || '') || !Array.isArray(stored.players) || !Array.isArray(stored.rounds)) continue;
        tournaments.set(stored.id, { ...stored, players: stored.players.slice(0, MAX_TOURNAMENT_PLAYERS), scores: stored.scores && typeof stored.scores === 'object' ? stored.scores : {}, byes: stored.byes && typeof stored.byes === 'object' ? stored.byes : {}, colors: stored.colors && typeof stored.colors === 'object' ? stored.colors : {} });
      }
      for (const [id, value] of Object.entries(raw.players || {})) {
        if (!/^[a-zA-Z0-9_-]{8,80}$/.test(id) || !value || typeof value !== 'object') continue;
        players.set(id, {
          id, name: safeName(value.name), rating: Math.max(100, Math.min(4000, Number(value.rating) || 1200)),
          games: Math.max(0, Number(value.games) || 0), wins: Math.max(0, Number(value.wins) || 0),
          draws: Math.max(0, Number(value.draws) || 0), losses: Math.max(0, Number(value.losses) || 0),
          best: Math.max(100, Number(value.best) || 1200), joinedAt: value.joinedAt || new Date().toISOString()
        });
      }
      for (const stored of (raw.rooms || [])) {
        if (!stored || !/^[A-Z2-9]{6}$/.test(stored.code) || Date.now() - Number(stored.updatedAt || stored.createdAt || 0) > ROOM_TTL_MS) continue;
        try {
          const room = {
            ...stored, visibility: stored.visibility === 'public' ? 'public' : 'private', spectatable: stored.spectatable === true, tournamentId: stored.tournamentId || null, tournamentRound: stored.tournamentRound || null, chat: [], position: parseFen(stored.fen), history: (stored.historyFens || [stored.fen]).map(parseFen),
            moves: Array.isArray(stored.moves) ? stored.moves.slice(-500) : [], clocks: stored.clocks || { white: stored.baseMs, black: stored.baseMs },
            status: stored.status === 'finished' ? 'finished' : stored.status === 'waiting' ? 'waiting' : 'paused', turnStartedAt: null,
            disconnectTimer: null, rematchVotes: new Set(), updatedAt: Date.now()
          };
          if (room.status === 'waiting' && (room.seats?.white || room.seats?.black)) rooms.set(room.code, room);
          else if (room.status === 'paused' && room.seats?.white && room.seats?.black) rooms.set(room.code, room);
        } catch {}
      }
    } catch (error) { if (error.code !== 'ENOENT') console.error('[online] Store load failed:', error.message); }
    loaded = true;
  }
  await init();

  function playerRecord(id, name) {
    let record = players.get(id);
    if (!record) {
      record = { id, name: safeName(name), rating: 1200, games: 0, wins: 0, draws: 0, losses: 0, best: 1200, joinedAt: new Date().toISOString() };
      players.set(id, record);
    } else if (name) record.name = safeName(name);
    return record;
  }
  function send(peer, type, payload = {}) { if (peer && !peer.closed) peer.send({ type, ...payload }); }
  function broadcastPresence() {
    const onlineCount = peerByPlayer.size;
    for (const peer of peers) if (peer.playerId && !peer.closed) send(peer, 'presence', { onlineCount });
  }
  function fail(peer, message, code = 'invalid') { send(peer, 'error', { message, code }); }
  function getSide(room, id) { return room.seats.white === id ? 'white' : room.seats.black === id ? 'black' : null; }
  function online(id) { return Boolean(peerByPlayer.get(id) && !peerByPlayer.get(id).closed); }
  function currentClocks(room, now = Date.now()) {
    const clocks = { ...room.clocks };
    if (room.status === 'active' && room.turnStartedAt) {
      const side = room.position.turn === 1 ? 'white' : 'black';
      clocks[side] = Math.max(0, clocks[side] - (now - room.turnStartedAt));
    }
    return clocks;
  }
  function roomSnapshot(room, playerId, viewerRole = 'player') {
    const white = players.get(room.seats.white), black = players.get(room.seats.black);
    const now = Date.now();
    return {
      type: 'room_state',
      room: {
        code: room.code, status: room.status, rated: room.rated, visibility: room.visibility || 'private', spectatable: room.spectatable === true,
        timeControl: `${Math.round(room.baseMs / 1000)}+${Math.round(room.incrementMs / 1000)}`,
        players: {
          white: white ? { id: white.id, name: white.name, rating: white.rating, connected: online(white.id) } : null,
          black: black ? { id: black.id, name: black.name, rating: black.rating, connected: online(black.id) } : null
        },
        yourSide: viewerRole === 'spectator' ? null : getSide(room, playerId), viewerRole, fen: toFen(room.position), turn: room.position.turn === 1 ? 'white' : 'black',
        claimableDraw: viewerRole !== 'spectator' && getSide(room, playerId) === (room.position.turn === 1 ? 'white' : 'black') && currentDrawClaim(room),
        spectatorCount: spectatorsByRoom.get(room.code)?.size || 0, chat: (room.chat || []).slice(-20), tournamentId: room.tournamentId || null,
        clocks: currentClocks(room, now), serverNow: now,
        moves: room.moves, lastMove: room.lastMove, lastSan: room.lastSan,
        drawOfferBy: room.drawOfferBy, result: room.result, resultTitle: room.resultTitle, ratingChange: room.ratingChange || null,
        createdAt: room.createdAt, updatedAt: room.updatedAt
      }
    };
  }
  function currentDrawClaim(room) {
    const status = getGameStatus(room.history);
    return Boolean(status.canClaimThreefold || status.canClaimFifty);
  }
  function broadcastRoom(room) {
    for (const id of [room.seats.white, room.seats.black]) {
      if (!id) continue;
      const peer = peerByPlayer.get(id);
      if (peer && !peer.closed) send(peer, 'room_state', roomSnapshot(room, id).room);
    }
    for (const peer of spectatorsByRoom.get(room.code) || []) {
      if (peer && !peer.closed) send(peer, 'room_state', roomSnapshot(room, null, 'spectator').room);
    }
  }
  async function afterChange() { await persist(); }
  function roomByPeer(peer) { return peer.roomCode ? rooms.get(peer.roomCode) : null; }
  function attachSeat(peer, room, side) {
    peer.roomCode = room.code;
    peer.queueKey = null;
    room.seats[side] = peer.playerId;
    room.updatedAt = Date.now();
  }
  function startRoom(room) {
    room.position = initialState(); room.history = [room.position]; room.moves = [];
    room.rematchVotes?.clear();
    room.lastMove = null; room.lastSan = null; room.drawOfferBy = null; room.ratingChange = null;
    room.status = 'active'; room.result = null; room.resultTitle = '';
    room.clocks = { white: room.baseMs, black: room.baseMs };
    room.turnStartedAt = Date.now(); room.updatedAt = Date.now();
    if (room.disconnectTimer) clearTimeout(room.disconnectTimer);
    room.disconnectTimer = null;
  }
  function newRoom({ code = makeCode(), whiteId, blackId = null, rated = true, baseMs = 300000, incrementMs = 3000, status = 'waiting', visibility = 'private', spectatable = false, tournamentId = null, tournamentRound = null }) {
    const room = {
      code, seats: { white: whiteId || null, black: blackId || null }, rated: Boolean(rated), visibility: visibility === 'public' ? 'public' : 'private', spectatable: Boolean(spectatable), tournamentId, tournamentRound, chat: [],
      baseMs, incrementMs, status, position: initialState(), history: [initialState()], moves: [],
      clocks: { white: baseMs, black: baseMs }, turnStartedAt: null, lastMove: null, lastSan: null,
      drawOfferBy: null, result: null, resultTitle: '', createdAt: Date.now(), updatedAt: Date.now(),
      disconnectTimer: null, rematchVotes: new Set()
    };
    rooms.set(code, room);
    return room;
  }
  function leaveQueue(peer) {
    if (!peer.queueKey) return;
    const queue = queues.get(peer.queueKey) || [];
    const next = queue.filter(entry => entry.peer !== peer);
    if (next.length) queues.set(peer.queueKey, next); else queues.delete(peer.queueKey);
    peer.queueKey = null;
  }
  function randomSide() { return crypto.randomInt(2) ? 'white' : 'black'; }
  function beginQueueMatch(first, second, settings) {
    const whitePeer = randomSide() === 'white' ? first : second;
    const blackPeer = whitePeer === first ? second : first;
    const spectatable = settings.spectatable === true;
    const room = newRoom({ whiteId: whitePeer.playerId, blackId: blackPeer.playerId, rated: settings.rated, baseMs: settings.baseMs, incrementMs: settings.incrementMs, status: 'active', visibility: spectatable ? 'public' : 'private', spectatable });
    attachSeat(whitePeer, room, 'white'); attachSeat(blackPeer, room, 'black'); startRoom(room);
    broadcastRoom(room); persist();
  }
  function queuePlayer(peer, data) {
    if (peer.roomCode || peer.spectatingCode) return fail(peer, 'Leave your current room or spectating session before entering matchmaking.');
    const timeControl = String(data.timeControl || '300+3');
    if (!TIME_CONTROLS.has(timeControl)) return fail(peer, 'Choose one of the available time controls.');
    const rated = data.rated !== false;
    const spectatable = data.spectatable === true;
    const key = `${rated ? 'rated' : 'casual'}:${timeControl}`;
    const [baseSec, incSec] = timeControl.split('+').map(Number);
    leaveQueue(peer);
    const now = Date.now();
    const myRating = players.get(peer.playerId)?.rating || 1200;
    const queue = (queues.get(key) || []).filter(entry => !entry.peer.closed && entry.peer.playerId !== peer.playerId);
    const opponent = findMatchmakingOpponent(myRating, queue, now, rated);
    if (opponent) {
      const remaining = queue.filter(entry => entry !== opponent);
      if (remaining.length) queues.set(key, remaining); else queues.delete(key);
      peer.queueKey = null; opponent.peer.queueKey = null;
      beginQueueMatch(peer, opponent.peer, { rated, baseMs: baseSec * 1000, incrementMs: incSec * 1000, spectatable: spectatable && opponent.spectatable === true });
      return;
    }
    leaveQueue(peer);
    queue.push({ peer, rating: myRating, addedAt: now, spectatable }); queues.set(key, queue); peer.queueKey = key;
    send(peer, 'queue_waiting', { timeControl, rated, spectatable, position: 1, ratingWindow: rated ? matchmakingRatingWindow(0) : null });
  }
  function createPrivateRoom(peer, data) {
    if (peer.roomCode || peer.spectatingCode) return fail(peer, 'Finish or leave your current game or spectating session first.');
    leaveQueue(peer);
    const timeControl = String(data.timeControl || '300+3');
    if (!TIME_CONTROLS.has(timeControl)) return fail(peer, 'Choose one of the available time controls.');
    const [baseSec, incSec] = timeControl.split('+').map(Number);
    let code = makeCode(); while (rooms.has(code)) code = makeCode();
    const chosen = ['white', 'black'].includes(data.color) ? data.color : randomSide();
    const visibility = data.visibility === 'public' ? 'public' : 'private';
    const room = newRoom({ code, whiteId: chosen === 'white' ? peer.playerId : null, blackId: chosen === 'black' ? peer.playerId : null, rated: data.rated !== false, baseMs: baseSec * 1000, incrementMs: incSec * 1000, visibility, spectatable: data.spectatable === true });
    room.waitingColor = chosen; peer.roomCode = code;
    send(peer, 'room_state', roomSnapshot(room, peer.playerId).room);
    send(peer, 'invite_created', { code, link: data.link || '', visibility });
    persist();
  }
  function joinPrivateRoom(peer, data) {
    if (peer.roomCode || peer.spectatingCode) return fail(peer, 'Finish or leave your current game or spectating session first.');
    leaveQueue(peer);
    const code = String(data.code || '').toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 6);
    const room = rooms.get(code);
    if (!room) return fail(peer, 'That room code is invalid or expired.', 'room_unavailable');
    if (room.status === 'waiting') {
      const hostId = room.seats.white || room.seats.black;
      if (hostId && !online(hostId)) return fail(peer, 'The room host is offline. Ask them to reconnect before joining.', 'room_host_offline');
    }
    if (room.status !== 'waiting') {
      return fail(peer, 'That game has already started or is full. Use Watch game for spectator access, or ask the host for a new waiting room.', 'room_already_started');
    }
    if (room.seats.white === peer.playerId || room.seats.black === peer.playerId) return fail(peer, 'You are already the host of this room.');
    const side = room.seats.white ? 'black' : 'white';
    if (room.seats[side]) return fail(peer, 'This room is already full.');
    attachSeat(peer, room, side);
    startRoom(room);
    broadcastRoom(room); persist();
  }
  function safeTournamentTitle(value) {
    return String(value || 'ChessForge Swiss').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 36) || 'ChessForge Swiss';
  }
  function tournamentStats(t, id) {
    const p = players.get(id);
    return { id, name: p?.name || 'Guest', rating: p?.rating || 1200, score: Number(t.scores?.[id]) || 0, byes: Number(t.byes?.[id]) || 0, whiteGames: Number(t.colors?.[id]?.white) || 0, blackGames: Number(t.colors?.[id]?.black) || 0 };
  }
  function tournamentView(t, viewerId = null) {
    const standings = t.players.map(id => tournamentStats(t, id)).sort((a,b) => b.score-a.score || b.rating-a.rating || a.name.localeCompare(b.name));
    const names = Object.fromEntries(standings.map(p => [p.id,p.name]));
    return { id:t.id, name:t.name, format:'Swiss', hostId:t.hostId, hostName:names[t.hostId] || 'Host', isHost:viewerId===t.hostId, status:t.status, currentRound:t.currentRound, roundsPlanned:t.roundsPlanned, timeControl:t.timeControl, playerCount:t.players.length, maxPlayers:t.maxPlayers, players:standings, standings, rounds:t.rounds.map(r=>({number:r.number,status:r.status,matches:r.matches.map(m=>({...m,whiteName:names[m.white]||'Guest',blackName:m.black?(names[m.black]||'Guest'):'Bye',isBye:Boolean(m.bye)}))})), createdAt:t.createdAt };
  }
  function broadcastTournament(t) {
    for (const id of t.players) { const peer=peerByPlayer.get(id); if (peer && !peer.closed) send(peer,'tournament_state',{tournament:tournamentView(t,id)}); }
  }
  function hasPlayed(t,a,b) { return t.rounds.some(r=>r.matches.some(m=>!m.bye&&((m.white===a&&m.black===b)||(m.white===b&&m.black===a)))); }
  function chooseColors(t,a,b,roundNo) {
    const ca=t.colors[a]||{white:0,black:0}, cb=t.colors[b]||{white:0,black:0};
    const da=ca.white-ca.black, db=cb.white-cb.black;
    if (da<db) return [a,b]; if (db<da) return [b,a];
    return roundNo%2 ? [a,b] : [b,a];
  }
  function startTournamentRound(t) {
    const roundNo=t.currentRound+1;
    const ordered=t.players.map(id=>tournamentStats(t,id)).sort((a,b)=>b.score-a.score||b.rating-a.rating||a.name.localeCompare(b.name));
    const pool=ordered.map(p=>p.id), matches=[];
    if (pool.length%2) {
      let byeIndex=-1;
      for (let i=pool.length-1;i>=0;i--) if (!(t.byes[pool[i]]||0)) { byeIndex=i; break; }
      if (byeIndex<0) byeIndex=pool.length-1;
      const bye=pool.splice(byeIndex,1)[0];
      t.scores[bye]=(Number(t.scores[bye])||0)+1; t.byes[bye]=(Number(t.byes[bye])||0)+1;
      matches.push({white:bye,black:null,roomCode:null,result:'1-0',status:'finished',bye:true});
    }
    while (pool.length>=2) {
      const first=pool.shift(); let bestIndex=0,bestCost=Infinity;
      for (let i=0;i<pool.length;i++) {
        const opponent=pool[i], repeat=hasPlayed(t,first,opponent)?1000000:0;
        const ratingGap=Math.abs((players.get(first)?.rating||1200)-(players.get(opponent)?.rating||1200));
        const ca=t.colors[first]||{white:0,black:0}, cb=t.colors[opponent]||{white:0,black:0};
        const colorPenalty=Math.abs((ca.white-ca.black)-(cb.white-cb.black))*30;
        const cost=repeat+ratingGap+colorPenalty;
        if(cost<bestCost){bestCost=cost;bestIndex=i;}
        if(repeat===0&&i===0)break;
      }
      const second=pool.splice(bestIndex,1)[0], [whiteId,blackId]=chooseColors(t,first,second,roundNo);
      matches.push({white:whiteId,black:blackId,roomCode:null,result:null,status:'active',bye:false});
    }
    const [baseSec,incSec]=t.timeControl.split('+').map(Number);
    for(const match of matches.filter(m=>!m.bye)){
      const whitePeer=peerByPlayer.get(match.white), blackPeer=peerByPlayer.get(match.black);
      for(const peer of [whitePeer,blackPeer]) if(peer?.roomCode){const old=rooms.get(peer.roomCode);if(old&&old.status!=='finished')throw new Error('Every tournament player must finish their current game first.');peer.roomCode=null;}
      const room=newRoom({whiteId:match.white,blackId:match.black,rated:false,baseMs:baseSec*1000,incrementMs:incSec*1000,status:'active',visibility:'public',spectatable:true,tournamentId:t.id,tournamentRound:roundNo});
      match.roomCode=room.code;
      if(whitePeer)attachSeat(whitePeer,room,'white'); if(blackPeer)attachSeat(blackPeer,room,'black');
      startRoom(room); broadcastRoom(room);
    }
    const complete=matches.every(m=>m.status==='finished');
    t.currentRound=roundNo; t.rounds.push({number:roundNo,status:complete?'complete':'active',startedAt:Date.now(),matches});
    t.status=complete?(roundNo>=t.roundsPlanned?'finished':'round_complete'):'round_active';
    t.updatedAt=Date.now(); broadcastTournament(t); persist();
  }
  function recordTournamentResult(room,result) {
    const t=room.tournamentId?tournaments.get(room.tournamentId):null; if(!t)return null;
    const round=t.rounds.find(r=>r.number===room.tournamentRound), match=round?.matches.find(m=>m.roomCode===room.code);
    if(!match||match.status==='finished')return null;
    match.result=result; match.status='finished'; match.finishedAt=Date.now();
    if(result==='1-0')t.scores[match.white]=(Number(t.scores[match.white])||0)+1;
    else if(result==='0-1')t.scores[match.black]=(Number(t.scores[match.black])||0)+1;
    else {t.scores[match.white]=(Number(t.scores[match.white])||0)+.5;t.scores[match.black]=(Number(t.scores[match.black])||0)+.5;}
    if(round.matches.every(m=>m.status==='finished')){round.status='complete';t.status=t.currentRound>=t.roundsPlanned?'finished':'round_complete';}
    t.updatedAt=Date.now();
    for(const id of [match.white,match.black]){const peer=peerByPlayer.get(id);if(peer?.roomCode===room.code)peer.roomCode=null;}
    return t;
  }
  function createTournament(peer,data) {
    if(peer.roomCode||peer.queueKey||peer.spectatingCode)return fail(peer,'Leave your current game, queue, or spectating room before creating a tournament.');
    const t={id:`T${makeCode()}`,name:safeTournamentTitle(data.name),hostId:peer.playerId,maxPlayers:Math.max(4,Math.min(MAX_TOURNAMENT_PLAYERS,Math.round(Number(data.maxPlayers)||8))),roundsPlanned:Math.max(2,Math.min(7,Math.round(Number(data.rounds)||3))),timeControl:TIME_CONTROLS.has(String(data.timeControl))?String(data.timeControl):'300+3',status:'registration',currentRound:0,players:[peer.playerId],scores:{[peer.playerId]:0},byes:{},colors:{},rounds:[],createdAt:Date.now(),updatedAt:Date.now()};
    tournaments.set(t.id,t); broadcastTournament(t); persist();
  }
  function joinTournament(peer,data) {
    if(peer.roomCode||peer.queueKey||peer.spectatingCode)return fail(peer,'Leave your current game, queue, or spectating room before joining a tournament.');
    const t=tournaments.get(String(data.id||'').toUpperCase()); if(!t||t.status!=='registration')return fail(peer,'This tournament is not accepting registrations.');
    if(t.players.includes(peer.playerId)){broadcastTournament(t);return;}
    if(t.players.length>=t.maxPlayers)return fail(peer,'This tournament is full.');
    t.players.push(peer.playerId);t.scores[peer.playerId]=0;t.byes[peer.playerId]=0;t.colors[peer.playerId]={white:0,black:0};t.updatedAt=Date.now();broadcastTournament(t);persist();
  }
  function leaveTournament(peer,data) {
    const id=String(data.id||'').toUpperCase(),t=tournaments.get(id);if(!t||t.status!=='registration')return fail(peer,'You can only leave before the tournament starts.');
    if(!t.players.includes(peer.playerId))return fail(peer,'You are not registered for this tournament.');
    t.players=t.players.filter(pid=>pid!==peer.playerId);delete t.scores[peer.playerId];delete t.byes[peer.playerId];delete t.colors[peer.playerId];
    if(t.hostId===peer.playerId)t.hostId=t.players[0]||null;
    if(!t.players.length)tournaments.delete(id);else broadcastTournament(t);
    send(peer,'tournament_left',{id});persist();
  }
  function startTournament(peer,data,advance=false) {
    const t=tournaments.get(String(data.id||'').toUpperCase());if(!t)return fail(peer,'Tournament not found.');
    if(t.hostId!==peer.playerId)return fail(peer,'Only the tournament host can run rounds.');
    if(!advance&&t.status!=='registration')return fail(peer,'This tournament has already started.');
    if(advance&&t.status!=='round_complete')return fail(peer,'The current round is not finished yet.');
    if(advance&&t.currentRound>=t.roundsPlanned)return fail(peer,'All planned rounds are complete.');
    if(!advance&&t.players.length<2)return fail(peer,'At least two players are required.');
    for(const id of t.players){const p=peerByPlayer.get(id);if(!p||p.closed)return fail(peer,'Every registered player must be online to start a round.');const r=p.roomCode?rooms.get(p.roomCode):null;if(r&&r.status!=='finished')return fail(peer,'Every registered player must finish their current game first.');}
    try{startTournamentRound(t);}catch(error){fail(peer,error.message||'Could not start the tournament round.');}
  }

  async function finishRoom(room, result, title) {
    if (room.status === 'finished') return;
    room.status = 'finished'; room.result = result; room.resultTitle = title; room.turnStartedAt = null;
    room.updatedAt = Date.now(); room.drawOfferBy = null;
    const white = players.get(room.seats.white), black = players.get(room.seats.black);
    let ratingChange = null;
    if (room.rated && white && black) {
      const beforeW = white.rating, beforeB = black.rating;
      const scoreW = result === '1-0' ? 1 : result === '0-1' ? 0 : 0.5;
      const expectedW = 1 / (1 + 10 ** ((beforeB - beforeW) / 400));
      const kW = white.games < 20 ? 32 : 24, kB = black.games < 20 ? 32 : 24;
      const changeW = Math.round(kW * (scoreW - expectedW));
      const changeB = Math.round(kB * ((1 - scoreW) - (1 - expectedW)));
      white.rating = Math.max(100, beforeW + changeW); black.rating = Math.max(100, beforeB + changeB);
      white.games++; black.games++;
      if (scoreW === 1) { white.wins++; black.losses++; }
      else if (scoreW === 0) { black.wins++; white.losses++; }
      else { white.draws++; black.draws++; }
      white.best = Math.max(white.best, white.rating); black.best = Math.max(black.best, black.rating);
      ratingChange = { white: { before: beforeW, after: white.rating, change: white.rating - beforeW }, black: { before: beforeB, after: black.rating, change: black.rating - beforeB } };
    }
    const entry = {
      id: `${room.code}-${room.createdAt}`, date: new Date().toISOString(), code: room.code,
      whiteId: room.seats.white, blackId: room.seats.black,
      white: white?.name || 'White', black: black?.name || 'Black', result, title,
      rated: room.rated, whiteRating: white?.rating ?? null, blackRating: black?.rating ?? null,
      timeControl: `${Math.round(room.baseMs/1000)}+${Math.round(room.incrementMs/1000)}`,
      tournamentId: room.tournamentId || null, tournamentRound: room.tournamentRound || null,
      moves: (room.moves || []).slice(-180).map(move => ({ ply:move.ply, number:move.number, side:move.side, san:String(move.san||'').slice(0,16), uci:String(move.uci||'').slice(0,5) })),
      ratingChange
    };
    const recent = serviceStore.matches;
    recent.unshift(entry); serviceStore.matches = recent.slice(0, 300);
    room.ratingChange = ratingChange; room.updatedAt = Date.now();
    const completedTournament = room.tournamentId ? recordTournamentResult(room, result) : null;
    if (room.disconnectTimer) clearTimeout(room.disconnectTimer);
    room.disconnectTimer = null;
    // Flush the final room, rating, match-history, and tournament state before
    // notifying clients that the result is complete. This makes the finished
    // state durable before the UI advances or a reconnect can observe it.
    await persist();
    if (completedTournament) broadcastTournament(completedTournament);
    broadcastRoom(room);
  }
  function timeoutRoom(room, side) {
    const opponent = side === 'white' ? 'black' : 'white';
    const opponentRecord = players.get(room.seats[opponent]);
    const hasMatingMaterial = opponentRecord && room.position.board.some((piece, i) => i >= 0 && !(i & 0x88) && piece !== '.' && (opponent === 'white' ? piece === piece.toUpperCase() : piece === piece.toLowerCase()) && piece.toLowerCase() !== 'k');
    finishRoom(room, !hasMatingMaterial ? '1/2-1/2' : (opponent === 'white' ? '1-0' : '0-1'), hasMatingMaterial ? 'Flag fall' : 'Timeout draw — insufficient mating material');
  }
  function tickClocks() {
    const now = Date.now();
    for (const room of rooms.values()) {
      if (room.status !== 'active' || !room.turnStartedAt) continue;
      const side = room.position.turn === 1 ? 'white' : 'black';
      if (room.clocks[side] - (now - room.turnStartedAt) <= 0) timeoutRoom(room, side);
    }
  }
  function pauseForDisconnect(room, playerId) {
    if (room.status === 'waiting' || room.status === 'finished') return;
    if (room.status === 'active' && room.turnStartedAt) {
      const side = room.position.turn === 1 ? 'white' : 'black';
      room.clocks[side] = Math.max(0, room.clocks[side] - (Date.now() - room.turnStartedAt));
      room.turnStartedAt = null;
    }
    room.status = 'paused'; room.updatedAt = Date.now();
    broadcastRoom(room);
    if (room.disconnectTimer) clearTimeout(room.disconnectTimer);
    room.disconnectTimer = setTimeout(() => {
      if (room.status !== 'paused') return;
      const missing = [room.seats.white, room.seats.black].find(id => !online(id));
      if (!missing) return;
      const side = getSide(room, missing), opponent = side === 'white' ? 'black' : 'white';
      finishRoom(room, opponent === 'white' ? '1-0' : '0-1', 'Won by disconnection');
    }, RECONNECT_GRACE_MS);
    persist();
  }
  function resumeRoom(peer, code) {
    const room = rooms.get(String(code || '').toUpperCase());
    if (!room || room.status === 'finished' || !getSide(room, peer.playerId)) return fail(peer, 'Your saved online game is no longer available.', 'resume_unavailable');
    if (room.disconnectTimer) { clearTimeout(room.disconnectTimer); room.disconnectTimer = null; }
    peer.roomCode = room.code;
    if (room.status === 'paused' && online(room.seats.white) && online(room.seats.black)) {
      room.status = 'active'; room.turnStartedAt = Date.now(); room.updatedAt = Date.now();
    }
    broadcastRoom(room); persist();
  }
  function handleMove(peer, data) {
    if (peer.spectatingCode) return fail(peer, 'Spectators cannot move pieces.', 'spectator_read_only');
    const room = roomByPeer(peer);
    if (!room || room.status !== 'active') return fail(peer, 'This game is not accepting moves right now.');
    const side = getSide(room, peer.playerId);
    if (!side || (room.position.turn === 1 ? 'white' : 'black') !== side) return fail(peer, 'It is not your turn.');
    const before = room.position;
    const uci = String(data.uci || '').slice(0, 5);
    const move = findLegalMove(before, uci);
    if (!move) return fail(peer, 'That move is not legal in the current position.', 'illegal_move');
    const elapsed = room.turnStartedAt ? Date.now() - room.turnStartedAt : 0;
    room.clocks[side] = Math.max(0, room.clocks[side] - elapsed);
    if (room.clocks[side] <= 0) { timeoutRoom(room, side); return; }
    const san = moveSan(before, move);
    room.position = applyMove(before, move);
    room.history.push(room.position);
    room.clocks[side] += room.incrementMs;
    room.turnStartedAt = Date.now(); room.lastMove = moveToUci(move); room.lastSan = san;
    room.moves.push({ ply: room.moves.length + 1, number: before.fullmove, side, san, uci: room.lastMove });
    room.drawOfferBy = null; room.updatedAt = Date.now();
    const status = getGameStatus(room.history);
    if (status.done) finishRoom(room, status.result, status.title);
    else { broadcastRoom(room); persist(); }
  }
  function removeSpectator(peer, notifyPeer = true) {
    const code=peer.spectatingCode; if(!code)return;
    const set=spectatorsByRoom.get(code); if(set){set.delete(peer);if(!set.size)spectatorsByRoom.delete(code);}
    peer.spectatingCode=null;
    const room=rooms.get(code); if(room)broadcastRoom(room);
    if(notifyPeer)send(peer,'left_room');
  }
  function watchRoom(peer,data) {
    if(peer.roomCode||peer.queueKey||peer.spectatingCode)return fail(peer,'Leave your current game, queue, or viewing session first.');
    const code=String(data.code||'').toUpperCase().replace(/[^A-Z2-9]/g,'').slice(0,6),room=rooms.get(code);
    if(!room||!room.spectatable||!['active','paused','finished'].includes(room.status))return fail(peer,'That game is private, unavailable, or no longer live.','room_unavailable');
    if(room.seats.white===peer.playerId||room.seats.black===peer.playerId)return fail(peer,'You are already playing in this game.');
    const set=spectatorsByRoom.get(code)||new Set();
    if(set.size>=MAX_SPECTATORS_PER_ROOM)return fail(peer,'This game has reached its spectator limit.');
    set.add(peer);spectatorsByRoom.set(code,set);peer.spectatingCode=code;
    send(peer,'room_state',roomSnapshot(room,null,'spectator').room);broadcastRoom(room);
  }
  function sendQuickChat(peer,data) {
    const room=roomByPeer(peer)||(peer.spectatingCode?rooms.get(peer.spectatingCode):null);
    if(!room)return fail(peer,'Join or watch a game before sending a reaction.');
    const text=String(data.text||'');if(!QUICK_CHAT.includes(text))return fail(peer,'Choose one of the approved quick-chat messages.');
    const now=Date.now();peer.chatTimes=(peer.chatTimes||[]).filter(t=>now-t<10000);
    if(peer.chatTimes.length>=5)return fail(peer,'Please slow down before sending another reaction.');
    peer.chatTimes.push(now);
    const message={id:crypto.randomUUID(),name:players.get(peer.playerId)?.name||'Guest',role:peer.spectatingCode?'spectator':'player',side:getSide(room,peer.playerId),text,at:now};
    room.chat=Array.isArray(room.chat)?room.chat:[];room.chat.push(message);room.chat=room.chat.slice(-30);
    const recipients=[...new Set([peerByPlayer.get(room.seats.white),peerByPlayer.get(room.seats.black),...(spectatorsByRoom.get(room.code)||[])])];
    for(const recipient of recipients)if(recipient&&!recipient.closed)send(recipient,'chat_message',{message,code:room.code});
  }

  function handleMessage(peer, raw) {
    let message;
    try { message = JSON.parse(raw); } catch { return fail(peer, 'Message must be valid JSON.'); }
    if (!message || typeof message !== 'object' || Array.isArray(message) || typeof message.type !== 'string') return fail(peer, 'Invalid message.');
    const now = Date.now();
    if (peer.account && options.accountService?.isSessionActive && !options.accountService.isSessionActive(peer.account.sessionKey, peer.account.id)) {
      peer.close(4003, 'Account session expired. Sign in again.'); return;
    }
    peer.messageTimes = (peer.messageTimes || []).filter(t => now - t < 10000);
    peer.messageTimes.push(now);
    if (peer.messageTimes.length > 40) return peer.close(1008, 'Rate limit exceeded');
    if (message.type === 'hello') {
      if (peer.playerId) return fail(peer, 'Already connected.');
      const requestedId = String(message.id || '');
      const guestAuthenticated = /^[a-zA-Z0-9_-]{8,80}$/.test(requestedId) && validGuestToken(requestedId, message.token);
      // A valid HttpOnly account session takes priority over any client-supplied guest ID.
      // Account player IDs never receive portable guest tokens, preventing account impersonation.
      const id = peer.account?.playerId || (guestAuthenticated ? requestedId : crypto.randomUUID());
      const record = playerRecord(id, peer.account?.username || message.name);
      const old = peerByPlayer.get(id);
      if (old && old !== peer) { old.replaced = true; old.close(4001, 'Profile reconnected'); }
      peer.playerId = id; peer.name = record.name; peerByPlayer.set(id, peer);
      send(peer, 'welcome', { profile: { ...record, token: peer.account ? null : guestToken(id), account: Boolean(peer.account), username: peer.account?.username || null }, onlineCount: peerByPlayer.size });
      broadcastPresence();
      persist();
      const room = [...rooms.values()].find(r => r.status !== 'finished' && (r.seats.white === id || r.seats.black === id));
      if (room) resumeRoom(peer, room.code);
      return;
    }
    if (!peer.playerId) return fail(peer, 'Connect your player profile first.', 'not_ready');
    if (peer.spectatingCode && ['claim_draw','offer_draw','accept_draw','decline_draw','resign','rematch'].includes(message.type)) return fail(peer, 'Spectators cannot control the match.', 'spectator_read_only');
    switch (message.type) {
      case 'set_name': {
        const record = playerRecord(peer.playerId, message.name);
        peer.name = record.name;
        const room = roomByPeer(peer); if (room) broadcastRoom(room);
        send(peer, 'profile', { profile: record }); persist(); break;
      }
      case 'create_room': createPrivateRoom(peer, message); break;
      case 'join_room': joinPrivateRoom(peer, message); break;
      case 'queue': queuePlayer(peer, message); break;
      case 'watch_room': watchRoom(peer, message); break;
      case 'leave_watch': removeSpectator(peer, true); break;
      case 'quick_chat': sendQuickChat(peer, message); break;
      case 'create_tournament': createTournament(peer, message); break;
      case 'join_tournament': joinTournament(peer, message); break;
      case 'leave_tournament': leaveTournament(peer, message); break;
      case 'start_tournament': startTournament(peer, message, false); break;
      case 'advance_tournament': startTournament(peer, message, true); break;
      case 'cancel_queue': leaveQueue(peer); send(peer, 'queue_cancelled'); break;
      case 'move': handleMove(peer, message); break;
      case 'claim_draw': {
        const room = roomByPeer(peer); if (!room || room.status !== 'active') return fail(peer, 'There is no active game.');
        const side = getSide(room, peer.playerId); if (side !== (room.position.turn === 1 ? 'white' : 'black')) return fail(peer, 'Only the player whose turn it is can claim this draw.', 'not_your_turn');
        if (!currentDrawClaim(room)) return fail(peer, 'A threefold-repetition or 50-move draw is not currently claimable.');
        finishRoom(room, '1/2-1/2', 'Draw claimed under the chess rules'); break;
      }
      case 'offer_draw': {
        const room = roomByPeer(peer); if (!room || room.status !== 'active') return fail(peer, 'There is no active game.');
        room.drawOfferBy = getSide(room, peer.playerId); room.updatedAt = Date.now(); broadcastRoom(room); persist(); break;
      }
      case 'accept_draw': {
        const room = roomByPeer(peer); if (!room || room.status !== 'active' || !room.drawOfferBy || room.drawOfferBy === getSide(room, peer.playerId)) return fail(peer, 'There is no draw offer from your opponent.');
        finishRoom(room, '1/2-1/2', 'Draw by agreement'); break;
      }
      case 'decline_draw': {
        const room = roomByPeer(peer); if (!room || room.status !== 'active' || !room.drawOfferBy || room.drawOfferBy === getSide(room, peer.playerId)) return fail(peer, 'There is no draw offer from your opponent.');
        room.drawOfferBy = null; broadcastRoom(room); persist(); break;
      }
      case 'resign': {
        const room = roomByPeer(peer); if (!room || room.status !== 'active') return fail(peer, 'There is no active game.');
        const winner = getSide(room, peer.playerId) === 'white' ? 'black' : 'white';
        finishRoom(room, winner === 'white' ? '1-0' : '0-1', 'Resignation'); break;
      }
      case 'leave_room': {
        if (peer.spectatingCode) { removeSpectator(peer, true); break; }
        const room = roomByPeer(peer); if (!room) { leaveQueue(peer); send(peer, 'left_room'); break; }
        if (room.status === 'waiting') { rooms.delete(room.code); peer.roomCode = null; send(peer, 'left_room'); persist(); }
        else if (room.status === 'active') {
          const winner = getSide(room, peer.playerId) === 'white' ? 'black' : 'white';
          finishRoom(room, winner === 'white' ? '1-0' : '0-1', 'Resignation');
          peer.roomCode = null; send(peer, 'left_room');
        } else { peer.roomCode = null; send(peer, 'left_room'); }
        break;
      }
      case 'rematch': {
        const room = roomByPeer(peer); if (!room || room.status !== 'finished') return fail(peer, 'Rematch is available after a game ends.');
        room.rematchVotes.add(peer.playerId);
        const ids = [room.seats.white, room.seats.black];
        for (const id of ids) { const p = peerByPlayer.get(id); if (p) send(p, 'rematch_waiting', { accepted: room.rematchVotes.size, total: 2 }); }
        if (room.rematchVotes.size === 2) {
          room.seats = { white: ids[1], black: ids[0] };
          for (const id of ids) { const p = peerByPlayer.get(id); if (p) p.roomCode = room.code; }
          startRoom(room); broadcastRoom(room); persist();
        }
        break;
      }
      default: fail(peer, 'Unknown action.');
    }
  }

  server.on('upgrade', async (req, socket, head) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname !== '/ws') { socket.destroy(); return; }
    const origin = req.headers.origin || '';
    if (origin) {
      try { if (origin === 'null' || new URL(origin).host !== req.headers.host) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return; } }
      catch { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return; }
    }
    const key = req.headers['sec-websocket-key'];
    if (req.headers.upgrade?.toLowerCase() !== 'websocket' || !key || req.headers['sec-websocket-version'] !== '13') { socket.write('HTTP/1.1 400 Bad Request\r\n\r\n'); socket.destroy(); return; }
    let account = null;
    try { account = await options.accountService?.getSessionFromRequest(req) || null; }
    catch { account = null; }
    if (socket.destroyed) return;
    const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${accept}`, '\r\n'].join('\r\n'));
    const peer = new WebSocketPeer(socket, head);
    peer.account = account;
    peers.add(peer);
    peer.onMessage(raw => handleMessage(peer, raw));
    peer.onClose(() => {
      peers.delete(peer);
      if (peer.spectatingCode) removeSpectator(peer, false);
      if (peer.playerId && peerByPlayer.get(peer.playerId) === peer) {
        peerByPlayer.delete(peer.playerId);
        broadcastPresence();
        leaveQueue(peer);
        const room = roomByPeer(peer);
        if (room) pauseForDisconnect(room, peer.playerId);
      }
    });
  });

  const heartbeat = setInterval(() => {
    for (const peer of peers) {
      if (!peer.alive) { peer.terminate(); continue; }
      peer.alive = false; peer.ping();
    }
  }, 20000);
  heartbeat.unref?.();
  // Check flags frequently; a 20-second heartbeat would make short time controls unfair.
  let lastPrune = Date.now();
  const clockTicker = setInterval(() => {
    tickClocks();
    const now = Date.now();
    if (now - lastPrune > 60000) {
      lastPrune = now;
      for (const [code, room] of rooms) {
        const age = now - (room.updatedAt || room.createdAt || now);
        if ((room.status === 'waiting' || room.status === 'paused') && age > ROOM_TTL_MS) rooms.delete(code);
        else if (room.status === 'finished' && age > 7 * ROOM_TTL_MS) rooms.delete(code);
      }
    }
  }, 250);
  clockTicker.unref?.();


  async function deletePlayerData(playerId) {
    if (!playerId) return;
    const activePeer = peerByPlayer.get(playerId) || null;
    if (activePeer) leaveQueue(activePeer);

    // End any active/waiting match involving the account without awarding a
    // result or rating change, then return the other participants to the lobby.
    for (const room of [...rooms.values()]) {
      if (room.seats.white !== playerId && room.seats.black !== playerId) continue;
      if (room.disconnectTimer) clearTimeout(room.disconnectTimer);
      for (const seatId of [room.seats.white, room.seats.black]) {
        const participant = seatId ? peerByPlayer.get(seatId) : null;
        if (participant) { participant.roomCode = null; send(participant, 'left_room'); }
      }
      const spectators = spectatorsByRoom.get(room.code) || new Set();
      for (const spectator of spectators) { spectator.spectatingCode = null; send(spectator, 'left_room'); }
      spectatorsByRoom.delete(room.code);
      rooms.delete(room.code);
    }

    if (activePeer?.spectatingCode) removeSpectator(activePeer, false);
    if (activePeer) {
      peerByPlayer.delete(playerId);
      activePeer.playerId = null;
      activePeer.roomCode = null;
      activePeer.queueKey = null;
      activePeer.close(4001, 'Account deleted');
    }
    for (const [key, queue] of queues) {
      const remaining = queue.filter(entry => entry.peer.playerId !== playerId && !entry.peer.closed);
      if (remaining.length) queues.set(key, remaining); else queues.delete(key);
    }

    for (const [id, tournament] of tournaments) {
      if (!tournament.players.includes(playerId)) continue;
      tournament.players = tournament.players.filter(id => id !== playerId);
      delete tournament.scores[playerId]; delete tournament.byes[playerId]; delete tournament.colors[playerId];
      if (tournament.hostId === playerId) tournament.hostId = tournament.players[0] || null;
      for (const round of tournament.rounds) {
        round.matches = round.matches.filter(match => match.white !== playerId && match.black !== playerId);
        if (round.matches.every(match => match.status === 'finished')) round.status = 'complete';
      }
      if (!tournament.players.length) { tournaments.delete(id); continue; }
      const currentRound = tournament.rounds.find(round => round.number === tournament.currentRound);
      if (currentRound?.status === 'complete' && tournament.status === 'round_active') {
        tournament.status = tournament.currentRound >= tournament.roundsPlanned ? 'finished' : 'round_complete';
      }
      tournament.updatedAt = Date.now();
      broadcastTournament(tournament);
    }

    players.delete(playerId);
    serviceStore.matches = serviceStore.matches.filter(match => match.whiteId !== playerId && match.blackId !== playerId);
    broadcastPresence();
    await persist();
  }

  return {
    deletePlayerData,
    async handleHttp(req, res, url) {
      if (req.method === 'GET' && url.pathname === '/api/online/my-games') {
        let playerId = null;
        try { playerId = (await options.accountService?.getSessionFromRequest(req))?.playerId || null; } catch {}
        if (!playerId) {
          const guestId = String(req.headers['x-chessforge-guest-id'] || '');
          const guestTokenValue = String(req.headers['x-chessforge-guest-token'] || '');
          if (validGuestToken(guestId, guestTokenValue)) playerId = guestId;
        }
        if (!playerId) {
          res.writeHead(401, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' });
          res.end(JSON.stringify({ error:'Sign in or verify your guest player profile to view private game history.' })); return true;
        }
        const profile = players.get(playerId) || { rating:1200, games:0, wins:0, draws:0, losses:0, best:1200 };
        const matches = serviceStore.matches.filter(match => match.whiteId === playerId || match.blackId === playerId).slice(0,60).map(match => {
          const yourColor = match.whiteId === playerId ? 'white' : 'black';
          const yourResult = match.result === '1/2-1/2' ? 'draw' : (match.result === (yourColor === 'white' ? '1-0' : '0-1') ? 'win' : 'loss');
          const change = match.ratingChange?.[yourColor]?.change ?? null;
          return {
            id:match.id, date:match.date, result:match.result, title:match.title, rated:Boolean(match.rated),
            timeControl:match.timeControl || '', tournamentId:match.tournamentId || null, tournamentRound:match.tournamentRound || null,
            white:match.white, black:match.black, yourColor, yourResult, myRatingChange:change,
            myRatingBefore:match.ratingChange?.[yourColor]?.before ?? null, myRatingAfter:match.ratingChange?.[yourColor]?.after ?? null,
            moves:(match.moves || []).slice(-180).map(move => ({ ply:move.ply, number:move.number, side:move.side, san:move.san, uci:move.uci }))
          };
        });
        res.writeHead(200, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', 'Vary':'Cookie, X-ChessForge-Guest-Id' });
        res.end(JSON.stringify({ profile:{ rating:profile.rating, games:profile.games, wins:profile.wins, draws:profile.draws, losses:profile.losses, best:profile.best }, matches })); return true;
      }
      if (req.method === 'GET' && url.pathname === '/api/online/health') {
        const activeRooms = [...rooms.values()].filter(r => r.status === 'active' || r.status === 'paused' || r.status === 'waiting').length;
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: true, onlinePlayers: peerByPlayer.size, activeRooms, queuedPlayers: [...queues.values()].reduce((n, q) => n + q.length, 0) })); return true;
      }
      if (req.method === 'GET' && url.pathname === '/api/online/rooms') {
        const now = Date.now();
        const openRooms = [...rooms.values()]
          .filter(r => r.visibility === 'public' && r.status === 'waiting' && Boolean(r.seats.white) !== Boolean(r.seats.black) && online(r.seats.white || r.seats.black) && now - (r.createdAt || now) < ROOM_TTL_MS && !r.tournamentId)
          .sort((a,b) => b.createdAt - a.createdAt)
          .slice(0, 60)
          .map(r => {
            const hostId = r.seats.white || r.seats.black;
            const host = players.get(hostId);
            return { code:r.code, host:host?.name || 'Player', hostRating:host?.rating || 1200, hostColor:r.seats.white ? 'white' : 'black', rated:r.rated, spectatable:r.spectatable, timeControl:`${Math.round(r.baseMs/1000)}+${Math.round(r.incrementMs/1000)}`, createdAt:r.createdAt, seatsTaken:1, seatsTotal:2 };
          });
        res.writeHead(200, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' }); res.end(JSON.stringify({ rooms:openRooms })); return true;
      }
      if (req.method === 'GET' && url.pathname === '/api/online/live') {
        const live = [...rooms.values()].filter(r => (r.visibility === 'public' || r.tournamentId) && r.spectatable && ['active','paused'].includes(r.status) && r.seats.white && r.seats.black).sort((a,b) => b.updatedAt-a.updatedAt).slice(0,40).map(r => ({ code:r.code, status:r.status, rated:r.rated, timeControl:`${Math.round(r.baseMs/1000)}+${Math.round(r.incrementMs/1000)}`, white:players.get(r.seats.white)?.name||'White', black:players.get(r.seats.black)?.name||'Black', whiteRating:players.get(r.seats.white)?.rating||1200, blackRating:players.get(r.seats.black)?.rating||1200, moves:r.moves.length, spectators:spectatorsByRoom.get(r.code)?.size||0, tournamentId:r.tournamentId||null, updatedAt:r.updatedAt }));
        res.writeHead(200, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' }); res.end(JSON.stringify({ games:live })); return true;
      }
      if (req.method === 'GET' && url.pathname === '/api/online/tournaments') {
        const events = [...tournaments.values()].filter(t => ['registration','round_active','round_complete'].includes(t.status)).sort((a,b) => b.createdAt-a.createdAt).slice(0,30).map(t => tournamentView(t));
        res.writeHead(200, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' }); res.end(JSON.stringify({ tournaments:events })); return true;
      }
      if (req.method === 'GET' && url.pathname === '/api/online/leaderboard') {
        const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit')) || 25));
        const board = [...players.values()].filter(p => p.games > 0).sort((a, b) => b.rating - a.rating || b.wins - a.wins || a.name.localeCompare(b.name)).slice(0, limit).map((p, i) => ({ rank: i + 1, id: p.id, name: p.name, rating: p.rating, games: p.games, wins: p.wins, draws: p.draws, losses: p.losses }));
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        const matches = serviceStore.matches.filter(match => match.rated).slice(0, 20).map(({ whiteId, blackId, moves, ...match }) => match);
        res.end(JSON.stringify({ leaderboard: board, matches })); return true;
      }
      return false;
    },
    async close() {
      clearInterval(heartbeat); clearInterval(clockTicker);
      for (const peer of [...peers]) peer.close(1001, 'Server shutting down');
      // Closing sockets pauses active games; wait until that state and all rating writes reach disk.
      await persist();
      await saveChain;
    },
    get loaded() { return loaded; }
  };
}
