import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAccountService } from './account-auth.mjs';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'chessforge-accounts-'));
const deletedPlayers = [];
let accounts = await createAccountService({ dataDir, production:false, onDeletePlayer: async playerId => { deletedPlayers.push(playerId); } });
const server = http.createServer(async (req,res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (await accounts.handleHttp(req,res,url,`http://${req.headers.host}`)) return;
  res.writeHead(404); res.end();
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const base = `http://127.0.0.1:${server.address().port}`;
async function request(route, { method='GET', body, cookie, forwardedFor } = {}) {
  const headers = {};
  if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(`${base}${route}`, { method, headers, body:body===undefined?undefined:JSON.stringify(body) });
  return { response, data:await response.json().catch(()=>({})), cookie:response.headers.get('set-cookie') };
}
try {
  let availability = await request('/api/auth/username',{method:'POST',body:{username:'Knight_One'}});
  assert.equal(availability.data.available,true,'new usernames should be available');
  availability = await request('/api/auth/username',{method:'POST',body:{username:'ad'}});
  assert.equal(availability.data.available,false,'short usernames should be rejected');

  // The proxy-appended right-most address must remain the rate-limit key even
  // if a caller varies a forged left-most X-Forwarded-For value.
  let forwardedLimit;
  for (let i = 0; i < 31; i++) {
    forwardedLimit = await request('/api/auth/username',{method:'POST',body:{username:'ProxyCheck'},forwardedFor:`192.0.2.${i + 1}, 198.51.100.77`});
  }
  assert.equal(forwardedLimit.response.status,429,'caller-supplied forwarded addresses must not bypass username-check rate limits');

  const registered = await request('/api/auth/register',{method:'POST',body:{username:'Knight_One',password:'A-long-test-password-47'}});
  assert.equal(registered.response.status,201);
  assert.equal(registered.data.user.username,'Knight_One');
  assert.match(registered.data.recoveryCode,/^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
  assert.match(registered.cookie,/HttpOnly/i);
  assert.match(registered.cookie,/SameSite=Lax/i);
  const cookie = registered.cookie.split(';')[0];
  assert.ok(cookie.startsWith('cf_session='));

  const duplicate = await request('/api/auth/register',{method:'POST',body:{username:'knight_one',password:'A-long-test-password-47'}});
  assert.equal(duplicate.response.status,409,'usernames must be case-insensitively unique');
  const concurrentRegistration = await Promise.all([
    request('/api/auth/register',{method:'POST',body:{username:'Race_Handle',password:'Concurrent-test-password-18'}}),
    request('/api/auth/register',{method:'POST',body:{username:'race_handle',password:'Concurrent-test-password-19'}})
  ]);
  assert.deepEqual(concurrentRegistration.map(x=>x.response.status).sort(),[201,409],'concurrent case-insensitive sign-ups must not create duplicate usernames');
  const me = await request('/api/auth/me',{cookie});
  assert.equal(me.data.authenticated,true);
  assert.equal(me.data.user.playerId,registered.data.user.playerId);

  const unauthProgress = await request('/api/account/progress',{method:'PUT',body:{progress:{stats:{xp:900}}}});
  assert.equal(unauthProgress.response.status,401,'progress must require a session');
  const saved = await request('/api/account/progress',{method:'PUT',cookie,body:{progress:{stats:{rating:888,xp:120,lessons:['pieces','opening'],dayCounts:{'2026-12-16':2},matchHistory:[{id:'sample-game-01',date:'2026-12-16T12:00:00.000Z',mode:'bot',rated:true,white:'You',black:'Club Bot',result:'1-0',playerColor:'white',playerRatingBefore:800,playerRatingAfter:824,moves:['e4','e5','Nf3'],finalFen:'start'}]},battleData:{players:{one:{name:'Player One',rating:1300,games:4}},matches:[]},settings:{theme:'paper',showCoordinates:true,personalizeTutor:true},apiKey:'must-not-save'}}});
  assert.equal(saved.response.status,200);
  const loaded = await request('/api/account/progress',{cookie});
  assert.equal(loaded.data.progress.stats.xp,120);
  assert.equal(loaded.data.progress.stats.rating,888);
  assert.equal(loaded.data.progress.settings.theme,'paper');
  assert.equal(loaded.data.progress.settings.personalizeTutor,true,'tutor history-sharing preference survives account sync');
  assert.equal(loaded.data.progress.stats.matchHistory[0].moves[0],'e4','account sync retains recorded SAN moves');
  assert.equal(loaded.data.progress.stats.matchHistory[0].playerRatingAfter,824,'account sync retains the local Elo trail');
  assert.equal('apiKey' in loaded.data.progress,false,'arbitrary fields must not be stored');

  const wrongPassword = await request('/api/auth/login',{method:'POST',body:{username:'Knight_One',password:'wrong-password'}});
  assert.equal(wrongPassword.response.status,401);
  const login = await request('/api/auth/login',{method:'POST',body:{username:'knight_one',password:'A-long-test-password-47'}});
  assert.equal(login.response.status,200);
  const loginCookie=login.cookie.split(';')[0];

  await accounts.close();
  accounts = await createAccountService({ dataDir, production:false, onDeletePlayer: async playerId => { deletedPlayers.push(playerId); } });
  const afterRestart = await request('/api/auth/me',{cookie:loginCookie});
  assert.equal(afterRestart.data.authenticated,true,'sessions should survive a service restart on persistent storage');
  const progressAfterRestart = await request('/api/account/progress',{cookie:loginCookie});
  assert.equal(progressAfterRestart.data.progress.stats.xp,120,'account progress should persist after restart');

  const reset = await request('/api/auth/recover',{method:'POST',body:{username:'Knight_One',recoveryCode:registered.data.recoveryCode,newPassword:'Another-long-password-59'}});
  assert.equal(reset.response.status,200,'recovery code should reset a forgotten password');
  assert.ok(reset.data.recoveryCode && reset.data.recoveryCode !== registered.data.recoveryCode,'recovery should rotate the one-time code');
  const oldRecovery = await request('/api/auth/recover',{method:'POST',body:{username:'Knight_One',recoveryCode:registered.data.recoveryCode,newPassword:'Yet-another-password-99'}});
  assert.equal(oldRecovery.response.status,400,'old recovery code must stop working');
  const newLogin = await request('/api/auth/login',{method:'POST',body:{username:'Knight_One',password:'Another-long-password-59'}});
  assert.equal(newLogin.response.status,200);
  const concurrentRecovery = await Promise.all([
    request('/api/auth/recover',{method:'POST',body:{username:'Knight_One',recoveryCode:reset.data.recoveryCode,newPassword:'Race-recovery-password-22'}}),
    request('/api/auth/recover',{method:'POST',body:{username:'Knight_One',recoveryCode:reset.data.recoveryCode,newPassword:'Race-recovery-password-23'}})
  ]);
  assert.deepEqual(concurrentRecovery.map(x=>x.response.status).sort(),[200,400],'a recovery code must only succeed once when used concurrently');

  const logout = await request('/api/auth/logout',{method:'POST',cookie:loginCookie,body:{}});
  assert.equal(logout.response.status,200);
  const expired = await request('/api/auth/me',{cookie:loginCookie});
  assert.equal(expired.data.authenticated,false,'logout should revoke the session');

  const deleteAccount = await request('/api/auth/register',{method:'POST',body:{username:'Delete_Me',password:'Delete-this-account-82'}});
  assert.equal(deleteAccount.response.status,201);
  const deleteCookie = deleteAccount.cookie.split(';')[0];
  const wrongDeletePassword = await request('/api/account/delete',{method:'POST',cookie:deleteCookie,body:{password:'not-correct'}});
  assert.equal(wrongDeletePassword.response.status,401,'account deletion must require the correct password');
  const deleted = await request('/api/account/delete',{method:'POST',cookie:deleteCookie,body:{password:'Delete-this-account-82'}});
  assert.equal(deleted.response.status,200,'authenticated account holders can delete their own account');
  const deletedSession = await request('/api/auth/me',{cookie:deleteCookie});
  assert.equal(deletedSession.data.authenticated,false,'deletion must revoke all sessions');
  assert.ok(deletedPlayers.includes(deleteAccount.data.user.playerId),'deletion must clean up the online profile');

  const rawStore = await fs.readFile(path.join(dataDir,'accounts-store.json'),'utf8');
  assert.equal(rawStore.includes('A-long-test-password-47'),false,'plaintext password must never be written');
  assert.equal(rawStore.includes(registered.data.recoveryCode),false,'plaintext recovery code must never be written');

  const secureDir = await fs.mkdtemp(path.join(os.tmpdir(), 'chessforge-account-secure-'));
  const secureAccounts = await createAccountService({dataDir:secureDir,production:true});
  const secureServer = http.createServer(async(req,res)=>{const url=new URL(req.url,`http://${req.headers.host}`);if(await secureAccounts.handleHttp(req,res,url,`https://${req.headers.host}`))return;res.writeHead(404);res.end();});
  await new Promise(resolve=>secureServer.listen(0,'127.0.0.1',resolve));
  const secureResponse=await fetch(`http://127.0.0.1:${secureServer.address().port}/api/auth/register`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'SecureUser',password:'Secure-test-password-90'})});
  assert.match(secureResponse.headers.get('set-cookie')||'',/Secure/,'production session cookies must be Secure');
  secureServer.close(); await secureAccounts.close(); await fs.rm(secureDir,{recursive:true,force:true});

  console.log('Account tests passed: username availability and proxy-safe rate limits, concurrent unique sign-up, sign-in, hashed credentials, persistent sessions/progress, logout, one-time recovery under concurrency, account deletion, online-profile cleanup, and secure production cookies.');
} finally {
  server.close(); await accounts.close(); await fs.rm(dataDir,{recursive:true,force:true});
}
