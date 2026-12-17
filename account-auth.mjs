import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
const USERNAME_RE = /^[a-zA-Z0-9_]{3,18}$/;
const RESERVED = new Set(['admin','administrator','support','moderator','system','chessforge','root','owner','staff','help']);
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function normalizeUsername(value) { return String(value || '').trim().toLowerCase(); }
function safeUsername(value) { return String(value || '').trim(); }
function hashToken(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function timingSafeText(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
function cookieMap(header = '') {
  const result = {};
  for (const piece of String(header).split(';')) {
    const index = piece.indexOf('=');
    if (index < 1) continue;
    const name = piece.slice(0, index).trim();
    const value = piece.slice(index + 1).trim();
    try { result[name] = decodeURIComponent(value); } catch { result[name] = value; }
  }
  return result;
}
function recoveryCode() {
  let raw = '';
  for (let i = 0; i < 20; i++) raw += RECOVERY_ALPHABET[crypto.randomInt(RECOVERY_ALPHABET.length)];
  return raw.match(/.{1,5}/g).join('-');
}
function safeProgress(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Progress data is invalid.');
  const stats = input.stats && typeof input.stats === 'object' ? input.stats : {};
  const clamp = (value, min, max) => Math.max(min, Math.min(max, Number.isFinite(Number(value)) ? Number(value) : min));
  const cleanStats = {
    rating: clamp(stats.rating, 0, 4000), puzzleRating: clamp(stats.puzzleRating, 0, 4000),
    games: clamp(stats.games, 0, 1000000), wins: clamp(stats.wins, 0, 1000000), draws: clamp(stats.draws, 0, 1000000), losses: clamp(stats.losses, 0, 1000000),
    streak: clamp(stats.streak, 0, 10000), bestStreak: clamp(stats.bestStreak, 0, 10000), xp: clamp(stats.xp, 0, 100000000),
    lessons: [...new Set((Array.isArray(stats.lessons) ? stats.lessons : []).filter(x => typeof x === 'string' && /^[a-z0-9_-]{1,48}$/i.test(x)))].slice(0, 100),
    puzzlesSolved: clamp(stats.puzzlesSolved, 0, 1000000), dailyPuzzleDate: /^\d{4}-\d{2}-\d{2}$/.test(stats.dailyPuzzleDate || '') ? stats.dailyPuzzleDate : '',
    dayCounts: {}, ratingTrail: (Array.isArray(stats.ratingTrail) ? stats.ratingTrail : []).slice(-120).map(n => clamp(n, 0, 4000)),
    matchHistory: (Array.isArray(stats.matchHistory) ? stats.matchHistory : []).slice(0,60).filter(m => m && typeof m === 'object').map((m,index) => ({
      id:String(m.id||`legacy-${index}`).replace(/[^a-zA-Z0-9_-]/g,'').slice(0,64), date:typeof m.date==='string'?m.date.slice(0,40):'',
      mode:['bot','local','battle'].includes(m.mode)?m.mode:'local', rated:m.rated===true,
      white:String(m.white||'White').replace(/[\\u0000-\\u001f<>]/g,'').slice(0,22), black:String(m.black||'Black').replace(/[\\u0000-\\u001f<>]/g,'').slice(0,22),
      result:['1-0','0-1','1/2-1/2'].includes(m.result)?m.result:'*', title:String(m.title||'').replace(/[\\u0000-\\u001f<>]/g,'').slice(0,80),
      botElo:clamp(m.botElo,0,4000), playerColor:['white','black'].includes(m.playerColor)?m.playerColor:'',
      playerRatingBefore:m.playerRatingBefore===null||m.playerRatingBefore===undefined?null:clamp(m.playerRatingBefore,0,4000),
      playerRatingAfter:m.playerRatingAfter===null||m.playerRatingAfter===undefined?null:clamp(m.playerRatingAfter,0,4000),
      whiteRatingBefore:m.whiteRatingBefore===null||m.whiteRatingBefore===undefined?null:clamp(m.whiteRatingBefore,0,4000),
      blackRatingBefore:m.blackRatingBefore===null||m.blackRatingBefore===undefined?null:clamp(m.blackRatingBefore,0,4000),
      whiteRatingAfter:m.whiteRatingAfter===null||m.whiteRatingAfter===undefined?null:clamp(m.whiteRatingAfter,0,4000),
      blackRatingAfter:m.blackRatingAfter===null||m.blackRatingAfter===undefined?null:clamp(m.blackRatingAfter,0,4000),
      moves:(Array.isArray(m.moves)?m.moves:[]).slice(0,180).map(s=>String(s||'').replace(/[\\u0000-\\u001f]/g,'').slice(0,16)).filter(Boolean), finalFen:String(m.finalFen||'').slice(0,120)
    }))
  };
  if (stats.dayCounts && typeof stats.dayCounts === 'object' && !Array.isArray(stats.dayCounts)) {
    for (const [day, count] of Object.entries(stats.dayCounts).slice(-400)) if (/^\d{4}-\d{2}-\d{2}$/.test(day)) cleanStats.dayCounts[day] = clamp(count, 0, 1000);
  }
  const battle = input.battleData && typeof input.battleData === 'object' ? input.battleData : {};
  const players = {};
  if (battle.players && typeof battle.players === 'object' && !Array.isArray(battle.players)) {
    for (const [key, value] of Object.entries(battle.players).slice(0, 100)) {
      if (!value || typeof value !== 'object') continue;
      const id = String(key).slice(0, 64);
      players[id] = {
        name: String(value.name || 'Player').replace(/[<>\u0000-\u001f]/g, '').slice(0, 22),
        rating: clamp(value.rating, 100, 4000), games: clamp(value.games, 0, 100000), wins: clamp(value.wins, 0, 100000),
        draws: clamp(value.draws, 0, 100000), losses: clamp(value.losses, 0, 100000), best: clamp(value.best, 100, 4000)
      };
    }
  }
  const matches = (Array.isArray(battle.matches) ? battle.matches : []).slice(0, 100).filter(m => m && typeof m === 'object').map(m => ({
    date: typeof m.date === 'string' ? m.date.slice(0, 40) : '', white: String(m.white || '').slice(0, 22), black: String(m.black || '').slice(0, 22),
    result: ['1-0','0-1','1/2-1/2'].includes(m.result) ? m.result : '*',
    whiteBefore: clamp(m.whiteBefore, 100, 4000), blackBefore: clamp(m.blackBefore, 100, 4000), whiteAfter: clamp(m.whiteAfter, 100, 4000), blackAfter: clamp(m.blackAfter, 100, 4000),
    whiteChange: clamp(m.whiteChange, -1000, 1000), blackChange: clamp(m.blackChange, -1000, 1000)
  }));
  const settingValues = {
    learningLevel:['beginner','improving','advanced'], learnerStyle:['friendly','simple','coach','detailed'],
    learnerAudience:['general','young','teen','adult'], studyApproach:['mixed','practice','reading'],
    theme:['paper','dark'], boardTheme:['classic','green','slate'], moveAnimation:['verySlow','slow','normal','quick','off']
  };
  const settings = {};
  for (const [key, allowed] of Object.entries(settingValues)) if (allowed.includes(input.settings?.[key])) settings[key] = input.settings[key];
  for (const key of ['showCoordinates','showMoveHints','personalizeTutor']) if (typeof input.settings?.[key] === 'boolean') settings[key] = input.settings[key];
  const clean = { stats: cleanStats, battleData: { players, matches }, settings };
  if (Buffer.byteLength(JSON.stringify(clean)) > 120 * 1024) throw new Error('Progress backup is too large.');
  return clean;
}

export async function createAccountService({ dataDir, production = false, onDeletePlayer = null } = {}) {
  const root = path.resolve(dataDir || path.join(process.cwd(), 'data'));
  const file = path.join(root, 'accounts-store.json');
  const cookieName = production ? '__Host-cf_session' : 'cf_session';
  let store = { version: 1, users: [], sessions: {} };
  let saveQueue = Promise.resolve();
  const limits = new Map();
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  try {
    const saved = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!saved || !Array.isArray(saved.users) || !saved.sessions || typeof saved.sessions !== 'object' || Array.isArray(saved.sessions)) throw new Error('Account store has an invalid structure.');
    store = { version: 1, users: saved.users, sessions: saved.sessions };
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`Account store could not be loaded safely; startup stopped to avoid overwriting account data. ${error.message}`);
  }

  async function persist() {
    const snapshot = JSON.stringify(store);
    // Keep writes ordered and atomic. Propagate the current write failure to the
    // request that changed data, but let a later write recover the queue.
    const operation = saveQueue.catch(() => {}).then(async () => {
      const temp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(temp, snapshot, { mode: 0o600 });
      await fs.rename(temp, file);
    });
    saveQueue = operation;
    return operation;
  }
  function rateLimit(key, max, windowMs) {
    const now = Date.now();
    let item = limits.get(key);
    if (!item || item.until <= now) item = { count: 0, until: now + windowMs };
    item.count++; limits.set(key, item);
    if (limits.size > 5000) {
      for (const [k, v] of limits) if (v.until <= now) limits.delete(k);
      while (limits.size > 5000) limits.delete(limits.keys().next().value);
    }
    return item.count <= max;
  }
  async function passwordHash(password, salt) {
    const result = await scrypt(password, salt, 64, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    return Buffer.from(result).toString('hex');
  }
  const dummySalt = crypto.randomBytes(16).toString('hex');
  const dummyHash = await passwordHash('chessforge-invalid-login-placeholder', dummySalt);
  function findUser(username) { const key = normalizeUsername(username); return store.users.find(user => user.usernameKey === key) || null; }
  function publicUser(user) { return { id: user.id, username: user.username, playerId: user.playerId, createdAt: user.createdAt, progressSavedAt: user.progress?.savedAt || null }; }
  function setSessionCookie(res, token, maxAge = SESSION_TTL / 1000) {
    res.setHeader('Set-Cookie', `${cookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAge))}${production ? '; Secure' : ''}`);
  }
  function clearSessionCookie(res) { setSessionCookie(res, '', 0); }
  async function createSession(user) {
    const token = crypto.randomBytes(32).toString('base64url');
    const key = hashToken(token);
    const expiresAt = Date.now() + SESSION_TTL;
    store.sessions[key] = { userId: user.id, expiresAt };
    await persist();
    return token;
  }
  async function getSessionFromRequest(req) {
    const token = cookieMap(req.headers.cookie || '')[cookieName];
    if (!token || token.length < 32 || token.length > 128) return null;
    const key = hashToken(token), session = store.sessions[key];
    if (!session || session.expiresAt <= Date.now()) {
      if (session) { delete store.sessions[key]; void persist().catch(error => console.error('[accounts] Expired session cleanup failed:', error.message)); }
      return null;
    }
    const user = store.users.find(u => u.id === session.userId);
    if (!user) { delete store.sessions[key]; void persist().catch(error => console.error('[accounts] Orphaned session cleanup failed:', error.message)); return null; }
    return { id: user.id, username: user.username, playerId: user.playerId, createdAt: user.createdAt, sessionKey:key };
  }
  async function readJson(req, limit = 160 * 1024) {
    const chunks = []; let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > limit) throw new Error('Request is too large.');
      chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
    catch { throw new Error('Request body must be valid JSON.'); }
  }
  function reply(res, status, data, origin, extra = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': origin || '', 'Vary': 'Origin', ...extra });
    res.end(JSON.stringify(data));
  }
  function ip(req) {
    // Render and common reverse proxies append the connecting client address to
    // X-Forwarded-For. Use the right-most value so a caller-supplied left-most
    // value cannot rotate the in-memory rate-limit key on every request.
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').map(value => value.trim()).filter(Boolean);
    return String(forwarded.at(-1) || req.socket.remoteAddress || 'unknown').slice(0, 80);
  }
  async function handleHttp(req, res, url, origin = '') {
    const route = url.pathname;
    const isAuth = route.startsWith('/api/auth/');
    const isProgress = route === '/api/account/progress';
    const isAccountDelete = route === '/api/account/delete';
    if (!isAuth && !isProgress && !isAccountDelete) return false;
    if (route === '/api/auth/me' && req.method === 'GET') {
      const user = await getSessionFromRequest(req);
      reply(res, 200, { authenticated: Boolean(user), user }, origin); return true;
    }
    if (route === '/api/auth/username' && req.method === 'POST') {
      if (!rateLimit(`availability:${ip(req)}`, 30, 10 * 60 * 1000)) { reply(res, 429, { error: 'Too many username checks. Try again in a few minutes.' }, origin); return true; }
      try {
        const body = await readJson(req, 4096), username = safeUsername(body.username), key = normalizeUsername(username);
        if (!USERNAME_RE.test(username) || RESERVED.has(key)) { reply(res, 200, { available: false, message: 'Use 3–18 letters, numbers, or underscores. That username is reserved.' }, origin); return true; }
        reply(res, 200, { available: !findUser(key), message: findUser(key) ? 'That username is already taken.' : 'That username is available.' }, origin); return true;
      } catch (error) { reply(res, 400, { error: error.message }, origin); return true; }
    }
    if (route === '/api/auth/register' && req.method === 'POST') {
      if (!rateLimit(`register:${ip(req)}`, 6, 60 * 60 * 1000)) { reply(res, 429, { error: 'Too many account attempts. Try again later.' }, origin); return true; }
      try {
        const body = await readJson(req, 8192);
        const username = safeUsername(body.username), key = normalizeUsername(username), password = String(body.password || '');
        if (!USERNAME_RE.test(username) || RESERVED.has(key)) throw new Error('Choose a username with 3–18 letters, numbers, or underscores.');
        if (password.length < 10 || password.length > 128) throw new Error('Your password must be between 10 and 128 characters.');
        if (findUser(key)) { reply(res, 409, { error: 'That username is already taken. Try another one.' }, origin); return true; }
        const salt = crypto.randomBytes(16).toString('hex');
        const passHash = await passwordHash(password, salt);
        // scrypt is asynchronous: another registration may have claimed this
        // case-insensitive username while the hash was being calculated.
        if (findUser(key)) { reply(res, 409, { error: 'That username was just taken. Try another one.' }, origin); return true; }
        const code = recoveryCode();
        const user = { id: crypto.randomUUID(), playerId: crypto.randomUUID(), username, usernameKey: key, salt, passwordHash: passHash, recoveryHash: hashToken(code.replace(/-/g,'')), createdAt: new Date().toISOString(), progress: null };
        store.users.push(user);
        const token = await createSession(user);
        setSessionCookie(res, token);
        reply(res, 201, { user: publicUser(user), recoveryCode: code }, origin, { 'Set-Cookie': res.getHeader('Set-Cookie') }); return true;
      } catch (error) { reply(res, 400, { error: error.message }, origin); return true; }
    }
    if (route === '/api/auth/login' && req.method === 'POST') {
      try {
        const body = await readJson(req, 8192), usernameKey = normalizeUsername(body.username), attemptKey = `login:${ip(req)}:${usernameKey}`;
        if (!rateLimit(`login-ip:${ip(req)}`, 35, 15 * 60 * 1000) || !rateLimit(attemptKey, 10, 15 * 60 * 1000)) { reply(res, 429, { error: 'Too many sign-in attempts. Try again in 15 minutes.' }, origin); return true; }
        const user = findUser(usernameKey), password = String(body.password || '');
        if (password.length > 128) { reply(res, 401, { error: 'Username or password is incorrect.' }, origin); return true; }
        const candidate = await passwordHash(password, user?.salt || dummySalt);
        if (!user || !timingSafeText(candidate, user.passwordHash || dummyHash)) { reply(res, 401, { error: 'Username or password is incorrect.' }, origin); return true; }
        const token = await createSession(user);
        setSessionCookie(res, token);
        reply(res, 200, { user: publicUser(user) }, origin, { 'Set-Cookie': res.getHeader('Set-Cookie') }); return true;
      } catch (error) { reply(res, 400, { error: error.message }, origin); return true; }
    }
    if (route === '/api/auth/recover' && req.method === 'POST') {
      try {
        const body = await readJson(req, 8192), usernameKey = normalizeUsername(body.username), user = findUser(usernameKey);
        if (!rateLimit(`recover-ip:${ip(req)}`, 12, 60 * 60 * 1000) || !rateLimit(`recover:${ip(req)}:${usernameKey}`, 5, 60 * 60 * 1000)) { reply(res, 429, { error: 'Too many recovery attempts. Try again later.' }, origin); return true; }
        const code = String(body.recoveryCode || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), nextPassword = String(body.newPassword || '');
        if (!user || !timingSafeText(hashToken(code), user.recoveryHash || '') || nextPassword.length < 10 || nextPassword.length > 128) { reply(res, 400, { error: 'Recovery details are incorrect or the new password is invalid.' }, origin); return true; }
        const previousRecoveryHash = user.recoveryHash;
        const salt = crypto.randomBytes(16).toString('hex'), nextCode = recoveryCode();
        const nextHash = await passwordHash(nextPassword, salt);
        // A recovery code is single-use even when two reset requests arrive
        // concurrently. The first successful request consumes it.
        if (user.recoveryHash !== previousRecoveryHash) { reply(res, 400, { error: 'That recovery code has already been used. Sign in with the new password.' }, origin); return true; }
        user.salt = salt; user.passwordHash = nextHash; user.recoveryHash = hashToken(nextCode.replace(/-/g,''));
        for (const [sessionKey, session] of Object.entries(store.sessions)) if (session.userId === user.id) delete store.sessions[sessionKey];
        const token = await createSession(user); setSessionCookie(res, token); await persist();
        reply(res, 200, { user: publicUser(user), recoveryCode: nextCode }, origin, { 'Set-Cookie': res.getHeader('Set-Cookie') }); return true;
      } catch (error) { reply(res, 400, { error: error.message }, origin); return true; }
    }
    if (route === '/api/auth/logout' && req.method === 'POST') {
      const cookies = cookieMap(req.headers.cookie || ''), token = cookies[cookieName];
      if (token) delete store.sessions[hashToken(token)];
      await persist(); clearSessionCookie(res); reply(res, 200, { ok: true }, origin, { 'Set-Cookie': res.getHeader('Set-Cookie') }); return true;
    }
    if (route === '/api/account/delete' && req.method === 'POST') {
      if (!rateLimit(`delete-ip:${ip(req)}`, 8, 60 * 60 * 1000)) { reply(res, 429, { error: 'Too many account-management attempts. Try again later.' }, origin); return true; }
      const session = await getSessionFromRequest(req);
      if (!session) { reply(res, 401, { error: 'Sign in again before deleting your account.' }, origin); return true; }
      try {
        const body = await readJson(req, 8192), user = store.users.find(u => u.id === session.id);
        const password = String(body.password || '');
        if (!user || password.length > 128) { reply(res, 401, { error: 'Your password is incorrect.' }, origin); return true; }
        const candidate = await passwordHash(password, user.salt);
        if (!timingSafeText(candidate, user.passwordHash)) { reply(res, 401, { error: 'Your password is incorrect.' }, origin); return true; }
        if (typeof onDeletePlayer === 'function') await onDeletePlayer(user.playerId);
        store.users = store.users.filter(u => u.id !== user.id);
        for (const [sessionKey, active] of Object.entries(store.sessions)) if (active.userId === user.id) delete store.sessions[sessionKey];
        await persist(); clearSessionCookie(res);
        reply(res, 200, { ok: true, deleted: true }, origin, { 'Set-Cookie': res.getHeader('Set-Cookie') }); return true;
      } catch (error) { reply(res, 500, { error: 'The account could not be deleted completely. Please try again.' }, origin); return true; }
    }
    if (isProgress && req.method === 'GET') {
      const session = await getSessionFromRequest(req);
      if (!session) { reply(res, 401, { error: 'Sign in to access saved progress.' }, origin); return true; }
      const user = store.users.find(u => u.id === session.id);
      reply(res, 200, { progress: user?.progress || null, savedAt: user?.progress?.savedAt || null }, origin); return true;
    }
    if (isProgress && req.method === 'PUT') {
      const session = await getSessionFromRequest(req);
      if (!session) { reply(res, 401, { error: 'Sign in to save progress.' }, origin); return true; }
      try {
        const body = await readJson(req, 160 * 1024), progress = safeProgress(body.progress);
        const user = store.users.find(u => u.id === session.id);
        if (!user) { reply(res, 401, { error: 'Account not found. Sign in again.' }, origin); return true; }
        user.progress = { ...progress, savedAt: new Date().toISOString() };
        await persist(); reply(res, 200, { ok: true, savedAt: user.progress.savedAt }, origin); return true;
      } catch (error) { reply(res, 400, { error: error.message }, origin); return true; }
    }
    reply(res, 405, { error: 'Method not allowed.' }, origin); return true;
  }
  return { handleHttp, getSessionFromRequest, isSessionActive(sessionKey, userId) { const session = store.sessions[sessionKey]; return Boolean(session && session.userId === userId && session.expiresAt > Date.now()); }, get cookieName() { return cookieName; }, async close() { await persist(); } };
}
