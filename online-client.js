import {
  initialState, parseFen, toFen, generateLegalMoves, findLegalMove,
  applyMove, moveToUci, moveSan, PIECE_GLYPHS, inCheck
} from './engine.js';

const ONLINE_PROFILE_KEY = 'chessforge.online.profile.v1';
const ONLINE_SERVER_KEY = 'chessforge.online.server.v1';
let redraw = () => {};
let notify = () => {};
let socket = null;
let connectPromise = null;
let reconnectTimer = null;
let reconnectAttempt = 0;
let manualDisconnect = false;
let pendingInvite = new URLSearchParams(location.search).get('room') || '';
let onlineProfile = loadProfile();
let onlineState = {
  connected: false, connecting: false, error: '', queue: null, room: null,
  selected: null, pendingPromotion: null, awaitingMove: false,
  stageBeforeRequest: null, requestedServer: '', lastMessage: '',
  serverOnlineCount: 0, profile: null, leaderboard: [], recentMatches: [], publicRooms: [], liveGames: [], tournaments: [], tournament: null, lobbyTab: 'quick',
  fullscreen: false, rematchWaiting: false
};
let clockTimer = null;
let lastRoomRevision = 0;
let lastClockSync = 0;
function getTutorIdentityHeaders() {
  if (!onlineProfile?.token || !/^[a-zA-Z0-9_-]{8,80}$/.test(onlineProfile.id||'')) return {};
  return { 'X-ChessForge-Guest-Id': onlineProfile.id, 'X-ChessForge-Guest-Token': onlineProfile.token };
}
function getCurrentOnlineTutorGame() {
  const room=onlineState.room;
  if(!room || !Array.isArray(room.moves))return null;
  return { status:room.status, timeControl:room.timeControl, rated:room.rated, yourSide:room.yourSide||null, turn:room.turn, fen:room.fen, moves:room.moves.slice(-120).map(m=>({san:String(m.san||'').slice(0,16),side:m.side})) };
}

function loadProfile() {
  try {
    const raw = JSON.parse(localStorage.getItem(ONLINE_PROFILE_KEY) || '{}');
    const id = /^[a-zA-Z0-9_-]{8,80}$/.test(raw.id || '') ? raw.id : (crypto.randomUUID?.() || `cf_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`);
    const name = String(raw.name || '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 20) || `Guest ${id.slice(0, 4).toUpperCase()}`;
    const profile = { id, name, token: typeof raw.token === 'string' ? raw.token : '' };
    localStorage.setItem(ONLINE_PROFILE_KEY, JSON.stringify(profile));
    return profile;
  } catch {
    return { id: `cf_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`, name: 'Guest player' };
  }
}
function saveProfile() { try { localStorage.setItem(ONLINE_PROFILE_KEY, JSON.stringify(onlineProfile)); } catch {} }
function escapeHtml(value) { return String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c])); }
function safeServerBase() {
  let value = '';
  try { value = localStorage.getItem(ONLINE_SERVER_KEY) || ''; } catch {}
  if (!value && ['http:', 'https:'].includes(location.protocol)) value = location.origin;
  if (!value || location.protocol === 'file:') return '';
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol)) return '';
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname)) return '';
    return url.origin;
  } catch { return ''; }
}
function webSocketUrl(base) {
  const url = new URL(base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = '/ws'; url.search = ''; url.hash = '';
  return url.toString();
}
function send(type, payload = {}) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify({ type, ...payload })); return true;
}
function setError(message) { onlineState.error = message; onlineState.connecting = false; onlineState.awaitingMove = false; redraw(); }
function setProfileName(name) {
  const cleaned = String(name || '').replace(/[<>\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
  if (!cleaned) { notify('Choose a display name first.'); return false; }
  onlineProfile.name = cleaned; saveProfile();
  if (onlineState.connected) send('set_name', { name: cleaned });
  return true;
}
function connectOnline() {
  if (typeof WebSocket === 'undefined') { onlineState.connected = false; onlineState.connecting = false; onlineState.error = 'This browser context cannot open online connections. Open the hosted ChessForge website in a normal browser tab.'; return Promise.resolve(false); }
  if (socket?.readyState === WebSocket.OPEN) return Promise.resolve(true);
  if (connectPromise) return connectPromise;
  const base = safeServerBase();
  if (!base) { onlineState.connected = false; onlineState.connecting = false; onlineState.error = 'Online play needs the hosted ChessForge server. Open the deployed website or enter your server address below.'; return Promise.resolve(false); }
  manualDisconnect = false;
  onlineState.connecting = true; onlineState.error = ''; redraw();
  onlineState.requestedServer = base;
  connectPromise = new Promise(resolve => {
    let ws;
    try { ws = new WebSocket(webSocketUrl(base)); }
    catch { setError('The online server address is not valid.'); connectPromise = null; resolve(false); return; }
    socket = ws;
    let settled = false;
    const timeout = setTimeout(() => { if (!settled) { settled = true; try { ws.close(); } catch {} setError('The online server did not respond. Check the server address and try again.'); resolve(false); } }, 9000);
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ type: 'hello', id: onlineProfile.id, token: onlineProfile.token, name: onlineProfile.name }));
    });
    ws.addEventListener('message', event => {
      let message; try { message = JSON.parse(event.data); } catch { return; }
      onServerMessage(message);
      if (message.type === 'welcome' && !settled) { settled = true; clearTimeout(timeout); resolve(true); }
    });
    ws.addEventListener('error', () => {
      if (!settled) { settled = true; clearTimeout(timeout); onlineState.error = 'Could not connect to the online server.'; resolve(false); }
    });
    ws.addEventListener('close', () => {
      if (!settled) { settled = true; clearTimeout(timeout); resolve(false); }
      onlineState.connected = false; onlineState.connecting = false;
      if (!manualDisconnect && (onlineState.room || onlineState.queue)) scheduleReconnect();
      else redraw();
    });
  }).finally(() => { connectPromise = null; });
  return connectPromise;
}
function scheduleReconnect() {
  if (manualDisconnect || reconnectTimer) return;
  reconnectAttempt++;
  const delay = Math.min(15000, 700 * (2 ** Math.min(reconnectAttempt, 5)));
  onlineState.error = 'Connection lost. Reconnecting…'; redraw();
  reconnectTimer = setTimeout(() => { reconnectTimer = null; connectOnline(); }, delay);
}
function onServerMessage(message) {
  switch (message.type) {
    case 'welcome':
      onlineState.connected = true; onlineState.connecting = false; onlineState.error = '';
      reconnectAttempt = 0; onlineState.serverOnlineCount = message.onlineCount || 0;
      if (message.profile) { onlineProfile.id = message.profile.id; onlineProfile.name = message.profile.name; onlineProfile.token = message.profile.account ? '' : (message.profile.token || onlineProfile.token || ''); onlineState.profile = message.profile; saveProfile(); }
      if (onlineState.queue) send('queue', onlineState.queue);
      if (pendingInvite && !onlineState.room) {
        send('join_room', { code: pendingInvite.toUpperCase() }); pendingInvite = '';
      }
      loadLeaderboard(); loadClubOverview(true); redraw(); break;
    case 'presence':
      onlineState.serverOnlineCount = message.onlineCount || 0;
      if (pageIsOnline()) redraw();
      break;
    case 'profile':
      if (message.profile) { onlineProfile = { id: message.profile.id, name: message.profile.name, token: onlineProfile.token || '' }; onlineState.profile = message.profile; saveProfile(); }
      redraw(); break;
    case 'queue_waiting':
      onlineState.queue = { timeControl: message.timeControl, rated: message.rated, spectatable: message.spectatable === true };
      onlineState.error = ''; redraw(); break;
    case 'queue_cancelled': onlineState.queue = null; redraw(); break;
    case 'invite_created':
      onlineState.inviteLink = makeInviteLink(message.code);
      onlineState.lobbyTab = 'create';
      loadClubOverview(true);
      redraw(); break;
    case 'room_state':
      lastClockSync = globalThis.performance?.now?.() ?? Date.now();
      onlineState.room = message;
      onlineState.profile = message.players?.[message.yourSide] || onlineState.profile;
      onlineState.queue = null; onlineState.error = ''; onlineState.awaitingMove = false;
      onlineState.selected = null; onlineState.pendingPromotion = null; onlineState.rematchWaiting = false;
      try { localStorage.setItem('chessforge.online.active-room.v1', message.code); } catch {}
      if (message.status === 'finished') loadLeaderboard();
      lastRoomRevision = message.moves?.length || 0;
      ensureClockTicker(); redraw(); break;
    case 'chat_message':
      if (onlineState.room && onlineState.room.code === message.code) {
        onlineState.room.chat = [...(onlineState.room.chat || []), message.message].slice(-30);
        redraw();
      }
      break;
    case 'tournament_state':
      if (message.tournament) {
        onlineState.tournament = message.tournament;
        const index = onlineState.tournaments.findIndex(t => t.id === message.tournament.id);
        if (index >= 0) onlineState.tournaments[index] = message.tournament;
        else onlineState.tournaments.unshift(message.tournament);
        onlineState.tournaments = onlineState.tournaments.slice(0, 30);
        redraw();
      }
      break;
    case 'tournament_left':
      onlineState.tournament = null;
      loadClubOverview(true);
      redraw();
      break;
    case 'rematch_waiting':
      onlineState.rematchWaiting = true;
      onlineState.lastMessage = `Rematch accepted by ${message.accepted} of ${message.total} players.`;
      redraw(); break;
    case 'left_room':
      onlineState.room = null; onlineState.queue = null; onlineState.selected = null;
      onlineState.pendingPromotion = null; onlineState.awaitingMove = false; onlineState.rematchWaiting = false;
      try { localStorage.removeItem('chessforge.online.active-room.v1'); } catch {}
      redraw(); loadLeaderboard(); loadClubOverview(true); break;
    case 'error':
      onlineState.error = message.message || 'Online action failed.';
      onlineState.awaitingMove = false; onlineState.connecting = false;
      if (['room_unavailable','room_host_offline','room_already_started'].includes(message.code)) loadClubOverview(true);
      redraw(); break;
  }
}
function makeInviteLink(code) {
  const url = new URL(location.href);
  url.searchParams.set('room', code);
  return url.toString();
}
async function loadLeaderboard() {
  const base = safeServerBase(); if (!base) return;
  try {
    const response = await fetch(`${base}/api/online/leaderboard?limit=20`, { cache: 'no-store' });
    if (!response.ok) return;
    const data = await response.json();
    onlineState.leaderboard = data.leaderboard || [];
    onlineState.recentMatches = data.matches || [];
    if (pageIsOnline()) redraw();
  } catch {}
}
let isOnlinePage = false;
let lastOverviewLoad = 0;
let overviewLoadPromise = null;
let overviewRefreshTimer = null;
function pageIsOnline() { return isOnlinePage; }
async function loadClubOverview(force = false) {
  const now = Date.now();
  if (!force && now - lastOverviewLoad < 12000) return overviewLoadPromise;
  if (overviewLoadPromise) return overviewLoadPromise;
  lastOverviewLoad = now;
  const base = safeServerBase(); if (!base) return;
  overviewLoadPromise = Promise.all([
    fetch(`${base}/api/online/rooms`, { cache:'no-store' }).then(r => r.ok ? r.json() : {rooms:[]}).catch(() => ({rooms:[]})),
    fetch(`${base}/api/online/live`, { cache:'no-store' }).then(r => r.ok ? r.json() : {games:[]}).catch(() => ({games:[]})),
    fetch(`${base}/api/online/tournaments`, { cache:'no-store' }).then(r => r.ok ? r.json() : {tournaments:[]}).catch(() => ({tournaments:[]}))
  ]).then(([openRooms, live, events]) => {
    onlineState.publicRooms = openRooms.rooms || [];
    onlineState.liveGames = live.games || [];
    const current = new Map((onlineState.tournaments || []).map(t => [t.id,t]));
    for (const t of events.tournaments || []) if (!current.has(t.id)) current.set(t.id,t);
    onlineState.tournaments = [...current.values()].slice(0,30);
    if (pageIsOnline()) redraw();
  }).finally(() => { overviewLoadPromise = null; });
  return overviewLoadPromise;
}
function enterOnlinePage() { if (!isOnlinePage) { isOnlinePage = true; connectOnline(); loadLeaderboard(); loadClubOverview(true); overviewRefreshTimer = typeof globalThis.setInterval === 'function' ? globalThis.setInterval(() => { if (isOnlinePage && !onlineState.room) loadClubOverview(true); }, 12000) : null; } }
function leaveOnlinePage() { isOnlinePage = false; if (overviewRefreshTimer && typeof globalThis.clearInterval === 'function') { globalThis.clearInterval(overviewRefreshTimer); overviewRefreshTimer = null; } }
export async function refreshOnlineIdentity() {
  if (!isOnlinePage) return true;
  if (onlineState.room && onlineState.room.status !== 'finished') {
    notify('Finish or leave the current online game before switching account identity.');
    return false;
  }
  const old = socket;
  if (old && old.readyState === WebSocket.OPEN) {
    manualDisconnect = true;
    await new Promise(resolve => {
      const finish = () => resolve();
      old.addEventListener('close', finish, { once:true });
      try { old.close(4000, 'Account changed'); } catch { resolve(); }
      setTimeout(resolve, 900);
    });
  }
  socket = null; manualDisconnect = false; connectPromise = null;
  onlineState.connected = false; onlineState.connecting = false;
  return connectOnline();
}
function formatClock(milliseconds) {
  const ms = Math.max(0, milliseconds);
  const seconds = Math.ceil(ms / 1000);
  const mins = Math.floor(seconds / 60), secs = seconds % 60;
  return mins ? `${mins}:${String(secs).padStart(2, '0')}` : `0:${String(secs).padStart(2, '0')}.${Math.floor((ms % 1000) / 100)}`;
}
function liveClocks(room) {
  const clocks = { ...(room.clocks || {}) };
  if (room.status === 'active' && room.turn && Number.isFinite(room.serverNow)) {
    const now = globalThis.performance?.now?.() ?? Date.now();
    const elapsed = Math.max(0, now - (lastClockSync || now));
    clocks[room.turn] = Math.max(0, (clocks[room.turn] || 0) - elapsed);
  }
  return clocks;
}
function ensureClockTicker() {
  if (clockTimer) return;
  clockTimer = setInterval(() => {
    const room = onlineState.room;
    if (!room || !['active', 'paused'].includes(room.status)) return;
    const clocks = liveClocks(room);
    for (const side of ['white', 'black']) {
      const node = document.querySelector(`[data-online-clock="${side}"]`);
      if (node) { node.textContent = formatClock(clocks[side]); node.classList.toggle('clock-low', clocks[side] < 20000); }
    }
    const banner = document.querySelector('#online-turn-status');
    if (banner && room.status === 'active') banner.dataset.turn = room.turn;
  }, 100);
}
function renderOnlineBoard(room, orientation, selected, interactive) {
  let position; try { position = parseFen(room.fen); } catch { position = initialState(); }
  const legal = generateLegalMoves(position);
  const targets = selected === null ? [] : legal.filter(m => m.from === selected).map(m => m.to);
  const last = room.lastMove ? { from: room.lastMove.slice(0, 2), to: room.lastMove.slice(2, 4) } : null;
  let cells = '';
  for (let displayRow = 0; displayRow < 8; displayRow++) {
    for (let displayFile = 0; displayFile < 8; displayFile++) {
      const row = orientation === 1 ? displayRow : 7 - displayRow;
      const file = orientation === 1 ? displayFile : 7 - displayFile;
      const index = row * 16 + file;
      const piece = position.board[index], squareName = 'abcdefgh'[file] + (8 - row);
      const light = (row + file) % 2 === 0;
      const classes = ['square', light ? 'light' : 'dark'];
      if (selected === index) classes.push('selected');
      if (last && (squareName === last.from || squareName === last.to)) classes.push('last-move');
      if (piece !== '.') classes.push(piece === piece.toUpperCase() ? 'white-piece' : 'black-piece');
      if (targets.includes(index)) classes.push('online-target');
      const rank = displayFile === 0 ? `<span class="coord">${8 - row}</span>` : '';
      const fileLabel = displayRow === 7 ? `<span class="coord file-coord">${'abcdefgh'[file]}</span>` : '';
      cells += `<button class="${classes.join(' ')}" data-board="online" data-sq="${squareName}" aria-label="${piece === '.' ? 'Empty' : (piece === piece.toUpperCase() ? 'White ' : 'Black ') + piece.toLowerCase()} ${squareName}" ${interactive ? '' : 'disabled tabindex="-1"'}>${rank}${fileLabel}${targets.includes(index) ? `<span class="${piece === '.' ? 'move-dot' : 'capture-ring'}"></span>` : ''}${piece === '.' ? '' : `<span class="piece">${PIECE_GLYPHS[piece]}</span>`}</button>`;
    }
  }
  return `<div class="board-frame online-board-frame"><div class="chess-board" role="group" aria-label="Online chess board">${cells}</div></div>`;
}
function renderMoveList(moves) {
  if (!moves?.length) return '<div class="online-empty-moves">White moves first. Your game will appear here.</div>';
  const pairs = [];
  for (let i = 0; i < moves.length; i += 2) {
    const white = moves[i], black = moves[i + 1];
    pairs.push(`<div class="online-move-pair"><b>${Math.floor(i / 2) + 1}.</b><span>${escapeHtml(white?.san || '')}</span><span>${escapeHtml(black?.san || '…')}</span></div>`);
  }
  return pairs.slice(-12).join('');
}

function makeOnlinePgn(room) {
  const players = room.players || {};
  const cleanTag = value => String(value || 'Guest').replace(/[\\\"{}]/g, '').slice(0, 80);
  const date = new Date(room.createdAt || Date.now()).toISOString().slice(0, 10).replace(/-/g, '.');
  const result = room.result || '*';
  const headers = [
    `[Event \"ChessForge Online Match\"]`, `[Site \"ChessForge\"]`, `[Date \"${date}\"]`,
    `[White \"${cleanTag(players.white?.name || 'White')}\"]`, `[Black \"${cleanTag(players.black?.name || 'Black')}\"]`,
    `[Result \"${result}\"]`, `[TimeControl \"${cleanTag(room.timeControl || 'unknown')}\"]`
  ];
  const body = (room.moves || []).map((move, index) => move.side === 'white' ? `${move.number}. ${move.san}` : (index === 0 ? `${move.number}... ${move.san}` : move.san)).join(' ');
  return `${headers.join('\n')}\n\n${body}${body ? ' ' : ''}${result}`;
}

function renderOnlineGame() {
  const room = onlineState.room;
  const spectator = room.viewerRole === 'spectator';
  const side = spectator ? 'white' : (room.yourSide || 'white');
  const otherSide = side === 'white' ? 'black' : 'white';
  const orientation = spectator ? 1 : side === 'white' ? 1 : -1;
  const topSide = orientation === 1 ? 'black' : 'white';
  const bottomSide = orientation === 1 ? 'white' : 'black';
  const topPlayer = room.players?.[topSide] || {name:topSide === 'white' ? 'White' : 'Black',rating:1200,connected:false};
  const bottomPlayer = room.players?.[bottomSide] || {name:bottomSide === 'white' ? 'White' : 'Black',rating:1200,connected:false};
  const yourTurn = !spectator && room.status === 'active' && room.turn === side && !onlineState.awaitingMove;
  const clocks = liveClocks(room);
  const finished = room.status === 'finished';
  const result = spectator ? (room.result === '1/2-1/2' ? 'Draw' : `Game finished · ${room.result || ''}`) : (room.result === '1/2-1/2' ? 'Draw' : (room.result === (side === 'white' ? '1-0' : '0-1') ? 'You won' : 'You lost'));
  const turnText = spectator ? (finished ? result : `${room.turn === 'white' ? 'White' : 'Black'} to move · Watching live`) : room.status === 'waiting' ? 'Waiting for your opponent' : room.status === 'paused' ? 'Opponent reconnecting' : finished ? result : yourTurn ? 'Your move' : `${room.players?.[room.turn]?.name || room.turn} is thinking`;
  const statusLabel = spectator ? 'LIVE SPECTATING' : room.status === 'waiting' ? 'WAITING ROOM' : room.status === 'paused' ? 'RECONNECTING' : finished ? 'GAME OVER' : room.rated ? 'RATED ONLINE' : 'CASUAL ONLINE';
  const playerStrip = (color, player, place) => `<div class="online-player-strip ${spectator ? 'spectator-player' : color === side ? 'own-player' : 'opponent-player'}"><span class="online-player-marker">${color === 'white' ? '♙' : '♟'}</span><div class="online-player-name"><strong>${escapeHtml(player.name)}</strong><small>${spectator ? `${color.toUpperCase()} · ${player.connected ? 'ONLINE' : 'OFFLINE'}` : `${color === side ? 'YOU' : 'OPPONENT'} · ${color.toUpperCase()} · ${player.connected ? 'ONLINE' : 'OFFLINE'}`}</small></div><b class="online-player-rating">${player.rating ?? 1200}</b><time class="online-clock ${room.turn === color && room.status === 'active' ? 'clock-running' : ''}" data-online-clock="${color}">${formatClock(clocks[color])}</time></div>`;
  const promotion = !spectator && onlineState.pendingPromotion?.length ? `<div class="online-promotion"><strong>Choose promotion</strong>${onlineState.pendingPromotion.map(m => `<button class="btn btn-soft btn-small" data-online-promotion="${escapeHtml(moveToUci(m))}">${PIECE_GLYPHS[m.promotion.toUpperCase()]} ${({ q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' })[m.promotion]}</button>`).join('')}</div>` : '';
  const claimDrawAction = !spectator && room.claimableDraw ? `<button class="btn btn-outline" data-online-action="claim-draw">Claim draw</button>` : '';
  const drawAction = !spectator && (room.drawOfferBy && room.drawOfferBy !== side ? `<button class="btn btn-accent" data-online-action="accept-draw">Accept draw</button><button class="btn btn-ghost" data-online-action="decline-draw">Decline</button>` : `<button class="btn btn-outline" data-online-action="offer-draw" ${finished || room.status !== 'active' ? 'disabled' : ''}>Offer draw</button>`);
  const finishActions = finished ? `<div class="online-result-box"><span class="tiny-label">MATCH RESULT</span><h3>${escapeHtml(result)} · ${escapeHtml(room.resultTitle || '')}</h3>${!spectator && room.rated && room.ratingChange ? `<div class="online-rating-changes"><span>${escapeHtml(room.players.white?.name || 'White')}: ${room.ratingChange.white.change >= 0 ? '+' : ''}${room.ratingChange.white.change}</span><span>${escapeHtml(room.players.black?.name || 'Black')}: ${room.ratingChange.black.change >= 0 ? '+' : ''}${room.ratingChange.black.change}</span></div>` : '<p>Thanks for watching. Ratings are managed by the server.</p>'}<button class="btn btn-outline" data-online-action="download-pgn">Download PGN</button><button class="btn btn-outline" data-online-action="copy-pgn">Copy PGN</button>${spectator ? '<button class="btn btn-outline" data-online-action="leave-room">Back to online lobby</button>' : `<button class="btn btn-dark" data-online-action="rematch">Play rematch</button><button class="btn btn-outline" data-online-action="leave-room">Back to online lobby</button>${onlineState.rematchWaiting ? '<small>Waiting for the other player to accept the rematch…</small>' : ''}`}</div>` : '';
  const waiting = room.status === 'waiting' ? `<section class="online-waiting-card"><div class="online-waiting-icon">♞</div><div><strong>Your ${room.visibility === 'public' ? 'public room' : 'private room'} is ready.</strong><p>${room.visibility === 'public' ? 'Your room is listed in Public Rooms. Share the code too, or wait for someone to join.' : 'Share this link or six-character code with the person you want to play.'}</p><small>${room.visibility === 'public' ? 'PUBLIC · ANYONE CAN JOIN' : 'PRIVATE · CODE REQUIRED'} · ${room.spectatable ? 'Spectators allowed after the game starts' : 'Players only'}</small></div><div class="online-invite-code">${room.code}</div><div class="online-waiting-actions"><button class="btn btn-dark" data-online-action="copy-invite">Copy invite link</button><button class="btn btn-outline" data-online-action="copy-room-code">Copy code</button></div></section>` : '';
  const isPaused = room.status === 'paused';
  const chat = (room.chat || []).slice(-12).map(m => `<div class="online-chat-message"><strong>${escapeHtml(m.name)}</strong><span>${escapeHtml(m.text)}</span><small>${m.role === 'spectator' ? 'SPECTATOR' : (m.side || 'PLAYER').toUpperCase()}</small></div>`).join('') || '<p class="online-chat-empty">Quick reactions from players and spectators will appear here.</p>';
  const reactions = ['Good luck!','Nice move!','Well played.','Interesting position.','Thanks!','Good game!','Rematch?','I need a moment.'];
  const chatPanel = `<section class="online-chat-card"><div class="online-panel-heading"><strong>Club reactions</strong><span>${room.spectatorCount || 0} watching</span></div><div class="online-chat-log">${chat}</div><div class="online-quick-reactions">${reactions.map(text => `<button class="btn btn-ghost btn-small" data-online-action="quick-chat" data-chat-text="${escapeHtml(text)}">${escapeHtml(text)}</button>`).join('')}</div><small>Preset messages only. Keep it friendly.</small></section>`;
  const matchActions = spectator ? `<div class="online-match-actions"><button class="btn btn-outline" data-online-action="leave-room">Stop watching</button></div>` : finished ? finishActions : `<div class="online-match-actions">${claimDrawAction}${drawAction}<button class="btn btn-danger" data-online-action="resign" ${room.status !== 'active' ? 'disabled' : ''}>Resign</button></div>`;
  return `<section class="online-stage" id="online-stage" aria-label="Online chess match">
    <header class="online-stage-toolbar"><div class="online-wordmark"><span>♞</span><div><strong>CHESSFORGE</strong><small>${spectator ? 'WATCHING LIVE' : 'ONLINE MATCH'} · ${escapeHtml(room.code)}</small></div></div><div class="online-toolbar-actions"><span class="online-game-tag">${statusLabel} · ${escapeHtml(room.timeControl || '5+3')}</span><button class="btn btn-outline btn-small" data-online-action="fullscreen">⛶ Fullscreen</button><button class="btn btn-outline btn-small online-exit-fullscreen" data-online-action="exit-fullscreen">Exit fullscreen ✕</button><button class="btn btn-ghost btn-small" data-online-action="leave-room">${spectator ? 'Stop watching' : 'Leave game'}</button></div></header>
    ${onlineState.error ? `<div class="online-alert" role="alert">${escapeHtml(onlineState.error)}</div>` : ''}
    ${waiting}
    <div class="online-stage-layout">
      <div class="online-board-column">${playerStrip(topSide,topPlayer,'top')}${renderOnlineBoard(room, orientation, onlineState.selected, !spectator && yourTurn && !isPaused && !finished)}${promotion}${playerStrip(bottomSide,bottomPlayer,'bottom')}</div>
      <aside class="online-match-sidebar"><div class="online-turn-card ${yourTurn ? 'your-turn' : ''}" id="online-turn-status" data-turn="${room.turn}"><span class="tiny-label">${statusLabel}</span><strong>${escapeHtml(turnText)}</strong><small>${room.turn === 'white' ? 'White' : 'Black'} to move${spectator ? ' · Spectating' : room.yourSide === room.turn && yourTurn ? ' · You are up' : ''}</small></div>
        ${isPaused ? '<div class="online-alert">A player disconnected. The clock is paused while they reconnect.</div>' : ''}
        ${!spectator && room.drawOfferBy && room.drawOfferBy !== side ? '<div class="online-alert">Your opponent offered a draw.</div>' : ''}
        <section class="online-moves-card"><div class="online-panel-heading"><strong>Move list</strong><span>${room.moves?.length || 0} half-moves</span></div><div class="online-move-list">${renderMoveList(room.moves || [])}</div></section>
        ${chatPanel}
        ${finishActions || matchActions}
        <div class="online-match-footnote"><span>SERVER-VALIDATED CHESS</span><span>Moves, clocks and ratings are confirmed by the game server.</span></div>
      </aside>
    </div>
    <footer class="online-stage-footer"><span>${room.tournamentId ? `Tournament ${escapeHtml(room.tournamentId)} · Round ${room.tournamentRound}` : room.rated ? 'Rated match · Server rating' : 'Casual match · No rating changes'}</span><span>Room ${room.code} · ${spectator ? 'Live spectator view' : 'Keep this tab open while you play'}</span></footer>
  </section>`;
}

function renderOnlinePage() {
  enterOnlinePage();
  const room = onlineState.room;
  if (room) return renderOnlineGame();
  const rows = onlineState.leaderboard.length ? onlineState.leaderboard.slice(0, 10).map(p => `<div class="online-leader-row"><span>${String(p.rank).padStart(2, '0')}</span><strong>${escapeHtml(p.name)}</strong><small>${p.games} games</small><b>${p.rating}</b></div>`).join('') : '<div class="online-empty-leader">The global leaderboard will populate as players finish rated games.</div>';
  const recent = onlineState.recentMatches.length ? onlineState.recentMatches.slice(0, 6).map(m => `<div class="online-recent-row"><span><strong>${escapeHtml(m.white)}</strong> vs <strong>${escapeHtml(m.black)}</strong><small>${new Date(m.date).toLocaleDateString()}</small></span><b>${escapeHtml(m.result)}</b></div>`).join('') : '<div class="online-empty-leader">Completed rated games will show here.</div>';
  const base = safeServerBase();
  const roomSearch = new URLSearchParams(location.search).get('room') || '';
  const connection = onlineState.connected ? `<span class="online-connection-dot live"></span> Connected · ${Math.max(1, onlineState.serverOnlineCount)} players` : onlineState.connecting ? '<span class="online-connection-dot busy"></span> Connecting to game server…' : '<span class="online-connection-dot"></span> Not connected';
  const warning = onlineState.error ? `<div class="online-alert" role="alert">${escapeHtml(onlineState.error)}</div>` : '';
  const queuePanel = onlineState.queue ? `<section class="online-queue-banner"><span class="online-spinner"></span><div><strong>Finding an opponent…</strong><small>${onlineState.queue.rated ? `Rated · ${onlineState.queue.timeControl} · starts within ±150 Elo and widens every 10 seconds` : `Casual · ${onlineState.queue.timeControl} · no rating filter`} · ${onlineState.queue.spectatable ? 'Spectators enabled' : 'Private game'} · Keep this page open</small></div><button class="btn btn-outline btn-small" data-online-action="cancel-queue">Cancel</button></section>` : '';
  const liveRows = onlineState.liveGames.length ? onlineState.liveGames.map(g => `<div class="online-live-row"><div><strong>${escapeHtml(g.white)}</strong> <span>vs</span> <strong>${escapeHtml(g.black)}</strong><small>${g.rated ? 'Rated' : 'Casual'} · ${escapeHtml(g.timeControl)} · ${g.moves} moves · ${g.spectators} watching</small></div><button class="btn btn-outline btn-small" data-online-action="watch-room" data-room-code="${escapeHtml(g.code)}">Watch live</button></div>`).join('') : '<div class="online-empty-leader">No public live games yet. Enable spectators when creating a room, or watch tournament games here.</div>';
  const publicRoomRows = onlineState.publicRooms.length ? onlineState.publicRooms.map(r => `<div class="online-public-room"><div class="online-public-room-host"><span class="online-public-room-mark">♟</span><div><strong>${escapeHtml(r.host)}</strong><small>${escapeHtml(r.hostColor.toUpperCase())} · ${r.hostRating} Elo · ${escapeHtml(r.timeControl)} · ${r.rated ? 'Rated' : 'Casual'}</small></div></div><div class="online-public-room-meta"><span class="online-room-open-pill">1 OPEN SEAT</span><code>${escapeHtml(r.code)}</code></div><button class="btn btn-dark btn-small" data-online-action="join-public-room" data-room-code="${escapeHtml(r.code)}">Join room</button></div>`).join('') : '<div class="online-empty-leader">No public rooms are waiting right now. Create one and it will appear here for everyone.</div>';
  const tournamentRows = onlineState.tournaments.length ? onlineState.tournaments.map(t => {
    const registered = (t.players||[]).some(p=>p.id===onlineProfile.id), host = t.hostId===onlineProfile.id;
    const action = t.status==='registration' ? (registered ? (host ? `<button class="btn btn-dark btn-small" data-online-action="start-tournament" data-tournament-id="${t.id}" ${t.playerCount<2?'disabled':''}>Start event</button>` : `<button class="btn btn-ghost btn-small" data-online-action="leave-tournament" data-tournament-id="${t.id}">Leave</button>`) : `<button class="btn btn-outline btn-small" data-online-action="join-tournament" data-tournament-id="${t.id}" ${t.playerCount>=t.maxPlayers?'disabled':''}>Join</button>`) : (registered && host && t.status==='round_complete' ? `<button class="btn btn-dark btn-small" data-online-action="advance-tournament" data-tournament-id="${t.id}">Start round ${t.currentRound+1}</button>` : '');
    const pairings = (t.rounds?.at(-1)?.matches || []).map(m => m.isBye ? `<span class="online-pairing-line">${escapeHtml(m.whiteName)} received a bye · +1 point</span>` : `<span class="online-pairing-line">${escapeHtml(m.whiteName)} vs ${escapeHtml(m.blackName)} · ${escapeHtml(m.result || 'in progress')} ${m.roomCode && m.status!=='finished' ? `<button class="text-link" data-online-action="watch-room" data-room-code="${escapeHtml(m.roomCode)}">Watch</button>` : ''}</span>`).join('');
    return `<div class="online-tournament-row"><div><strong>${escapeHtml(t.name)}</strong><small>${t.playerCount}/${t.maxPlayers} players · ${t.roundsPlanned} rounds · ${escapeHtml(t.timeControl)} · ${escapeHtml(t.status.replaceAll('_',' '))}</small><div class="online-tournament-standings">${(t.standings||[]).slice(0,5).map((p,i)=>`<span>${i+1}. ${escapeHtml(p.name)} · ${p.score}</span>`).join('')}</div>${pairings ? `<div class="online-tournament-pairings">${pairings}</div>` : ''}</div>${action}</div>`;
  }).join('') : '<div class="online-empty-leader">No tournaments are open. Create a club event for your friends.</div>';
  const tabs = [
    ['quick','Quick play'], ['create','Create room'], ['join','Join room'], ['public','Public rooms'], ['live','Live games']
  ].map(([id,label]) => `<button type="button" class="online-lobby-tab ${onlineState.lobbyTab===id?'active':''}" data-online-tab="${id}" aria-selected="${onlineState.lobbyTab===id?'true':'false'}">${label}${id==='public' && onlineState.publicRooms.length ? `<span>${onlineState.publicRooms.length}</span>` : ''}</button>`).join('');
  const quickPanel = `<section class="card online-quick-card"><div class="online-panel-heading"><div><span class="tiny-label">QUICK MATCH</span><h3>Play someone now</h3><p>Get paired by time control. Rated matches start near your Elo and widen their search as you wait.</p></div><span class="online-quick-mark">⚔</span></div><div class="online-match-options"><label><span>Time control</span><select id="online-quick-time" class="select-control"><option value="180+2">Blitz · 3 + 2</option><option value="300+3" selected>Blitz · 5 + 3</option><option value="600+5">Rapid · 10 + 5</option><option value="900+10">Rapid · 15 + 10</option><option value="60+0">Bullet · 1 + 0</option><option value="1800+10">Classical · 30 + 10</option></select></label><label class="online-check-option"><input type="checkbox" id="online-quick-rated" checked><span>Rated game</span></label><label class="online-check-option"><input type="checkbox" id="online-quick-spectatable"><span>Allow public spectators</span></label></div><button class="btn btn-dark online-primary-button" data-online-action="quick-match" ${!onlineState.connected ? 'disabled' : ''}>Find opponent <span>→</span></button><small class="online-action-help">Games stay private unless you enable public spectators. A game starts only after another player joins the same queue. Rated results update your server-wide Elo.</small></section>`;
  const createPanel = `<section class="card online-friend-card"><div class="online-panel-heading"><div><span class="tiny-label">ROOM BUILDER</span><h3>Create a chess room</h3><p>Choose who can find the room. Every room gets a shareable six-character code and invite link.</p></div><span class="online-quick-mark">♞</span></div><div class="online-room-form-grid"><label><span>Room visibility</span><select id="online-room-visibility" class="select-control"><option value="private" selected>Private · invite code only</option><option value="public">Public · listed for everyone</option></select></label><label><span>Time control</span><select id="online-friend-time" class="select-control"><option value="300+3" selected>5 + 3</option><option value="180+2">3 + 2</option><option value="600+5">10 + 5</option><option value="900+10">15 + 10</option><option value="1800+10">30 + 10</option></select></label><label><span>Your color</span><select id="online-friend-color" class="select-control"><option value="random" selected>Random</option><option value="white">White</option><option value="black">Black</option></select></label></div><div class="online-room-checks"><label class="online-check-option"><input type="checkbox" id="online-friend-rated" checked><span>Rated match</span></label><label class="online-check-option"><input type="checkbox" id="online-friend-spectatable" checked><span>Allow spectators to watch once the game starts</span></label></div><button class="btn btn-accent online-primary-button" data-online-action="create-room" ${!onlineState.connected ? 'disabled' : ''}>Create room <span>→</span></button><p class="online-action-help">Private rooms never appear in Public Rooms or Live Games. Public rooms appear in the open-room list until a second player joins.</p></section>`;
  const joinPanel = `<section class="card online-join-room-card"><div class="online-panel-heading"><div><span class="tiny-label">JOIN BY INVITE</span><h3>Enter a room code</h3><p>Paste the six-character code or open a link someone shared with you.</p></div><span class="online-quick-mark">↗</span></div><div class="online-join-fields online-join-fields-large"><input id="online-room-code" class="text-control" value="${escapeHtml(roomSearch)}" maxlength="6" placeholder="e.g. K7M2QP" autocapitalize="characters" autocomplete="off"><button class="btn btn-dark" data-online-action="join-room" ${!onlineState.connected ? 'disabled' : ''}>Join as player</button><button class="btn btn-outline" data-online-action="watch-room-code" ${!onlineState.connected ? 'disabled' : ''}>Watch game</button></div><p class="online-action-help">Join as player only works while a seat is open. Use Watch game for an already-started room that allows spectators.</p></section>`;
  const publicPanel = `<section class="card online-public-rooms-card"><div class="online-panel-heading"><div><span class="tiny-label">OPEN WAITING ROOMS</span><h3>Public rooms</h3><p>These rooms are waiting for another player. Anyone can join an open seat.</p></div><button class="text-link" data-online-action="refresh-club">Refresh ↻</button></div><div class="online-public-room-list">${publicRoomRows}</div></section>`;
  const livePanel = `<section class="card online-live-card"><div class="online-panel-heading"><div><span class="tiny-label">SPECTATOR GALLERY</span><h3>Live games</h3><p>Watch public games in progress. Watching never gives control of the board or changes your rating.</p></div><button class="text-link" data-online-action="refresh-club">Refresh ↻</button></div><div class="online-live-list">${liveRows}</div></section>`;
  const activePanel = ({quick:quickPanel,create:createPanel,join:joinPanel,public:publicPanel,live:livePanel})[onlineState.lobbyTab] || quickPanel;
  return `<section class="online-page">
    <div class="online-hero"><div class="online-hero-copy"><span class="online-kicker">THE CHESSFORGE CLUB · LIVE</span><h2>Find a board.<br><em>Find your next rival.</em></h2><p>Join public rooms, create private challenges, share a room code, or watch games from around the club. The server validates moves and keeps online ratings.</p><div class="online-hero-status">${connection}</div></div><div class="online-hero-board" aria-hidden="true"><span>♜</span><span>♞</span><span>♝</span><span>♛</span><span>♚</span><span>♟</span><span>♙</span><span>♔</span><span>♕</span></div></div>
    ${warning}${queuePanel}
    <div class="online-lobby-grid"><div class="online-lobby-main">
      <section class="card online-profile-card"><div class="online-panel-heading"><div><span class="tiny-label">YOUR ONLINE PROFILE</span><h3>Choose your chess name</h3></div><span class="online-rating-chip">${onlineProfile.name ? 'GUEST PROFILE' : 'NEW PLAYER'}</span></div><div class="online-profile-fields"><label><span>Display name</span><input id="online-profile-name" class="text-control" value="${escapeHtml(onlineProfile.name)}" maxlength="20" autocomplete="nickname" placeholder="Your chess name"></label><div class="online-your-rating"><small>YOUR GLOBAL ELO</small><strong>${onlineState.profile?.rating ?? onlineState.leaderboard.find(p => p.id === onlineProfile.id)?.rating ?? 1200}</strong></div><button class="btn btn-outline" data-online-action="save-profile">Save name</button><div class="online-profile-transfer"><button class="btn btn-ghost btn-small" data-online-action="export-profile">Export profile</button><button class="btn btn-ghost btn-small" data-online-action="import-profile">Import profile</button><input type="file" id="online-import-profile" accept="application/json,.json" hidden></div></div><p class="online-profile-note">Your guest profile lives in this browser. Export it to carry the same server rating to another device. Keep the export private: it contains the sign-in token for this guest profile.</p></section>
      <nav class="online-lobby-tabs" aria-label="Online play sections">${tabs}</nav>
      ${activePanel}
      <section class="card online-tournament-card"><div class="online-panel-heading"><div><span class="tiny-label">CLUB EVENTS</span><h3>Swiss tournaments</h3><p>Host a small event, register players, and run rounds with standings and byes.</p></div></div><div class="online-tournament-create"><input id="online-tournament-name" class="text-control" maxlength="36" placeholder="Tournament name"><select id="online-tournament-rounds" class="select-control"><option value="2">2 rounds</option><option value="3" selected>3 rounds</option><option value="4">4 rounds</option><option value="5">5 rounds</option></select><select id="online-tournament-size" class="select-control"><option value="4">4 players</option><option value="8" selected>8 players</option><option value="16">16 players</option><option value="32">32 players</option></select><select id="online-tournament-time" class="select-control"><option value="180+2">3 + 2</option><option value="300+3" selected>5 + 3</option><option value="600+5">10 + 5</option></select><button class="btn btn-dark" data-online-action="create-tournament" ${!onlineState.connected?'disabled':''}>Create event</button></div><div class="online-tournament-list">${tournamentRows}</div></section>
      <section class="online-server-settings"><div><strong>Server connection</strong><small>${base ? escapeHtml(base) : 'No hosted server address set'}</small></div><button class="btn btn-ghost btn-small" data-online-action="server-settings">Change</button><button class="btn btn-ghost btn-small" data-online-action="reconnect">Reconnect</button></section>
    </div><aside class="online-lobby-side"><section class="card online-leaderboard-card"><div class="online-panel-heading"><div><span class="tiny-label">GLOBAL RANKINGS</span><h3>Top players</h3></div><button class="text-link" data-online-action="refresh-leaderboard">Refresh ↻</button></div><div class="online-leader-list">${rows}</div></section><section class="card online-recent-card"><div class="online-panel-heading"><div><span class="tiny-label">AROUND THE CLUB</span><h3>Recent rated games</h3></div></div><div>${recent}</div></section><div class="online-honesty-note"><strong>How online ratings work</strong><p>New profiles start at 1200. Rated results use the Elo formula and are calculated by the server after checkmate, resignation, timeout, or an agreed draw.</p></div></aside></div>
  </section>`;
}
function handleOnlineTab(tab) {
  if (!['quick','create','join','public','live'].includes(tab)) return;
  onlineState.lobbyTab = tab;
  if (['public','live'].includes(tab)) loadClubOverview(true);
  redraw();
}
function showServerAddressDialog() {
  const current = safeServerBase() || '';
  const entered = prompt('Enter the full ChessForge server URL (for example, https://your-chessforge-service.onrender.com):', current);
  if (entered === null) return;
  try {
    const url = new URL(entered.trim());
    if (!['https:', 'http:'].includes(url.protocol) || (url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname))) throw new Error();
    localStorage.setItem(ONLINE_SERVER_KEY, url.origin);
    onlineState.error = ''; onlineState.connected = false; if (socket) socket.close();
    connectOnline();
  } catch { setError('Enter a valid HTTPS server URL. HTTP is allowed only for localhost.'); }
}
async function ensureOnlineConnection() {
  if (onlineState.connected && socket?.readyState === WebSocket.OPEN) return true;
  const connected = await connectOnline();
  if (!connected) {
    onlineState.error ||= 'Could not connect to the ChessForge game server. Reconnect and try again.';
    redraw();
    return false;
  }
  return true;
}

async function handleOnlineAction(action, element) {
  if (action === 'export-profile') {
    const profileFile = { app: 'ChessForge guest profile', version: 1, server: safeServerBase(), profile: { id: onlineProfile.id, name: onlineProfile.name, token: onlineProfile.token } };
    const blob = new Blob([JSON.stringify(profileFile, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = 'ChessForge-guest-profile.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); notify('Guest profile exported. Keep the file private.'); return true;
  }
  if (action === 'import-profile') { document.querySelector('#online-import-profile')?.click(); return true; }
  if (action === 'save-profile') {
    if (setProfileName(document.querySelector('#online-profile-name')?.value)) { notify('Online name saved.'); redraw(); }
    return true;
  }
  if (action === 'server-settings') { showServerAddressDialog(); return true; }
  if (action === 'reconnect') {
    manualDisconnect = false; if (socket && socket.readyState !== WebSocket.CLOSED) socket.close();
    onlineState.connected = false; onlineState.connecting = false; setTimeout(connectOnline, 50); return true;
  }
  if (action === 'refresh-leaderboard') { loadLeaderboard(); notify('Leaderboard refreshed.'); return true; }
  if (action === 'quick-match') {
    if (!setProfileName(document.querySelector('#online-profile-name')?.value)) return true;
    if (!await ensureOnlineConnection()) return true;
    const timeControl = document.querySelector('#online-quick-time')?.value || '300+3';
    const rated = document.querySelector('#online-quick-rated')?.checked !== false;
    const spectatable = document.querySelector('#online-quick-spectatable')?.checked === true;
    if (send('queue', { timeControl, rated, spectatable })) {
      onlineState.queue = { timeControl, rated, spectatable };
      onlineState.error = '';
    } else {
      onlineState.queue = null; onlineState.error = 'The connection closed before matchmaking started. Reconnect and try again.';
    }
    redraw(); return true;
  }
  if (action === 'cancel-queue') { send('cancel_queue'); onlineState.queue = null; redraw(); return true; }
  if (action === 'create-room') {
    if (!setProfileName(document.querySelector('#online-profile-name')?.value)) return true;
    if (!await ensureOnlineConnection()) return true;
    const timeControl = document.querySelector('#online-friend-time')?.value || '300+3';
    const color = document.querySelector('#online-friend-color')?.value || 'random';
    const rated = document.querySelector('#online-friend-rated')?.checked !== false;
    const spectatable = document.querySelector('#online-friend-spectatable')?.checked === true;
    const visibility = document.querySelector('#online-room-visibility')?.value === 'public' ? 'public' : 'private';
    if (!send('create_room', { timeControl, color, rated, spectatable, visibility })) { onlineState.error = 'Not connected. Reconnect and try again.'; redraw(); }
    return true;
  }
  if (action === 'join-public-room') {
    if (!await ensureOnlineConnection()) return true;
    const code = String(element?.dataset.roomCode || '').trim().toUpperCase();
    if (!/^[A-Z2-9]{6}$/.test(code)) { notify('That public room code is not valid.'); return true; }
    if (!send('join_room', { code })) notify('Could not connect. Reconnect and try again.');
    return true;
  }
  if (action === 'join-room') {
    if (!setProfileName(document.querySelector('#online-profile-name')?.value)) return true;
    if (!await ensureOnlineConnection()) return true;
    const code = (document.querySelector('#online-room-code')?.value || pendingInvite).trim().toUpperCase();
    if (!/^[A-Z2-9]{6}$/.test(code)) { onlineState.error = 'Enter a valid six-character room code.'; redraw(); return true; }
    if (!send('join_room', { code })) { onlineState.error = 'The connection closed before the room could be joined. Reconnect and try again.'; redraw(); }
    return true;
  }
  if (action === 'watch-room-code') {
    if (!await ensureOnlineConnection()) return true;
    const code = (document.querySelector('#online-room-code')?.value || '').trim().toUpperCase();
    if (!/^[A-Z2-9]{6}$/.test(code)) { onlineState.error = 'Enter a valid six-character room code to watch.'; redraw(); return true; }
    if (!send('watch_room', { code })) { onlineState.error = 'The connection closed before the game could be opened.'; redraw(); }
    return true;
  }
  if (action === 'copy-room-code') {
    const code = onlineState.room?.code; if (!code) return true;
    try { await navigator.clipboard.writeText(code); notify('Room code copied. Share it with anyone you want to invite.'); }
    catch { prompt('Copy this room code:', code); }
    return true;
  }
  if (action === 'copy-invite') {
    const room = onlineState.room; if (!room) return true;
    const link = makeInviteLink(room.code);
    try { await navigator.clipboard.writeText(link); notify('Invite link copied. Send it to your friend.'); }
    catch { prompt('Copy this invite link:', link); }
    return true;
  }
  if (action === 'refresh-club') { await loadClubOverview(true); loadLeaderboard(); notify('Live games and events refreshed.'); return true; }
  if (action === 'watch-room') { if (!await ensureOnlineConnection()) return true; const code=element?.dataset.roomCode || ''; if(!/^[A-Z2-9]{6}$/i.test(code)){onlineState.error='That live game code is invalid.';redraw();return true;} if(!send('watch_room',{code})){onlineState.error='The connection closed before the game could be opened.';redraw();} return true; }
  if (action === 'quick-chat') { const text=element?.dataset.chatText || ''; send('quick_chat',{text}); return true; }
  if (action === 'create-tournament') { if(!setProfileName(document.querySelector('#online-profile-name')?.value))return true; if(!onlineState.connected)await connectOnline(); send('create_tournament',{name:document.querySelector('#online-tournament-name')?.value||'ChessForge Swiss',rounds:Number(document.querySelector('#online-tournament-rounds')?.value||3),maxPlayers:Number(document.querySelector('#online-tournament-size')?.value||8),timeControl:document.querySelector('#online-tournament-time')?.value||'300+3'}); return true; }
  if (action === 'join-tournament' || action === 'leave-tournament' || action === 'start-tournament' || action === 'advance-tournament') { if(!onlineState.connected)await connectOnline(); const id=element?.dataset.tournamentId||''; const type=action==='join-tournament'?'join_tournament':action==='leave-tournament'?'leave_tournament':action==='start-tournament'?'start_tournament':'advance_tournament'; send(type,{id}); return true; }
  if (action === 'fullscreen') {
    const stage = document.querySelector('#online-stage');
    try { if (stage?.requestFullscreen) await stage.requestFullscreen(); else notify('Fullscreen is not available in this browser.'); }
    catch { notify('The browser could not enter fullscreen.'); }
    return true;
  }
  if (action === 'exit-fullscreen') {
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    return true;
  }
  if (action === 'claim-draw') { if (confirm('Claim a draw under the threefold-repetition or 50-move rule?')) send('claim_draw'); return true; }
  if (action === 'offer-draw') { send('offer_draw'); return true; }
  if (action === 'accept-draw') { send('accept_draw'); return true; }
  if (action === 'decline-draw') { send('decline_draw'); return true; }
  if (action === 'resign') { if (confirm('Resign this online game? Your opponent will win.')) send('resign'); return true; }
  if (action === 'leave-room') {
    if (onlineState.room?.viewerRole === 'spectator') { send('leave_watch'); return true; }
    if (onlineState.room?.status === 'active' && !confirm('Leave this game? Leaving an active rated game counts as a resignation.')) return true;
    send('leave_room'); return true;
  }
  if (action === 'download-pgn' || action === 'copy-pgn') {
    const room = onlineState.room; if (!room) return true;
    const pgn = makeOnlinePgn(room);
    if (action === 'copy-pgn') { try { await navigator.clipboard.writeText(pgn); notify('PGN copied.'); } catch { prompt('Copy the PGN:', pgn); } }
    else { const blob = new Blob([pgn], { type: 'application/x-chess-pgn;charset=utf-8' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `ChessForge-${room.code}.pgn`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); notify('PGN downloaded.'); }
    return true;
  }
  if (action === 'rematch') { send('rematch'); return true; }
  return false;
}
function handleOnlineBoard(square) {
  const room = onlineState.room;
  if (!room || room.status !== 'active' || onlineState.awaitingMove || room.turn !== room.yourSide) return;
  let position; try { position = parseFen(room.fen); } catch { return; }
  const index = (8 - Number(square[1])) * 16 + 'abcdefgh'.indexOf(square[0]);
  const legal = generateLegalMoves(position);
  if (onlineState.selected === null) {
    if (position.board[index] !== '.' && (position.board[index] === position.board[index].toUpperCase() ? 'white' : 'black') === room.yourSide) {
      onlineState.selected = index; redraw();
    }
    return;
  }
  if (position.board[index] !== '.' && (position.board[index] === position.board[index].toUpperCase() ? 'white' : 'black') === room.yourSide) {
    onlineState.selected = index; redraw(); return;
  }
  const choices = legal.filter(move => move.from === onlineState.selected && move.to === index);
  if (choices.length > 1) { onlineState.pendingPromotion = choices; redraw(); return; }
  if (choices.length === 1) submitOnlineMove(choices[0]);
  else { onlineState.selected = null; redraw(); }
}
function submitOnlineMove(move) {
  const uci = moveToUci(move);
  onlineState.awaitingMove = true; onlineState.selected = null; onlineState.pendingPromotion = null;
  send('move', { uci }); redraw();
}
function handleOnlinePromotion(uci) {
  const move = onlineState.pendingPromotion?.find(m => moveToUci(m) === uci);
  if (move) submitOnlineMove(move);
}
function onFullscreenChange() {
  const stage = document.querySelector('#online-stage');
  const active = document.fullscreenElement === stage;
  onlineState.fullscreen = active;
  const enter = document.querySelector('[data-online-action="fullscreen"]');
  const exit = document.querySelector('[data-online-action="exit-fullscreen"]');
  if (enter) enter.hidden = active;
  if (exit) exit.hidden = !active;
}
async function importGuestProfileFile(file) {
  if (!file) return;
  try {
    const bundle = JSON.parse(await file.text());
    const profile = bundle?.profile;
    if (bundle?.app !== 'ChessForge guest profile' || bundle.version !== 1 || !/^[a-zA-Z0-9_-]{8,80}$/.test(profile?.id || '') || typeof profile.token !== 'string' || profile.token.length < 40) throw new Error('That file is not a valid ChessForge guest profile export.');
    const currentServer = safeServerBase();
    if (bundle.server && currentServer && new URL(bundle.server).origin !== currentServer) throw new Error('This profile belongs to a different ChessForge server. Change the server address first.');
    if (onlineState.room && !confirm('Importing another profile disconnects your current player. An active match may be forfeited. Continue?')) return;
    onlineProfile = { id: profile.id, name: String(profile.name || 'Guest').slice(0, 20), token: profile.token };
    saveProfile(); onlineState.room = null; onlineState.queue = null; onlineState.profile = null;
    if (socket && socket.readyState !== WebSocket.CLOSED) socket.close();
    notify('Guest profile imported. Reconnecting to its online rating…');
    setTimeout(() => connectOnline(), 150);
    redraw();
  } catch (error) { notify(error.message || 'Could not import that profile.'); }
}
function configureOnline(callbacks = {}) {
  redraw = callbacks.render || (() => {});
  notify = callbacks.toast || (() => {});
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('change', event => {
    if (event.target?.id === 'online-import-profile') { importGuestProfileFile(event.target.files?.[0]); event.target.value = ''; }
  });
}

export {
  configureOnline, renderOnlinePage, handleOnlineAction, handleOnlineTab, handleOnlineBoard,
  handleOnlinePromotion, leaveOnlinePage, getTutorIdentityHeaders, getCurrentOnlineTutorGame
};
