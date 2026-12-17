import { spawn } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';

const port=43000+(process.pid%10000), fakePort=port+1;
const root=path.dirname(fileURLToPath(import.meta.url));
const dataDir=path.join(root,`.test-data-${process.pid}`);
await fs.rm(dataDir,{recursive:true,force:true});
const mockProvider=http.createServer(async(req,res)=>{
  res.setHeader('Content-Type','application/json');
  if(req.method==='GET'&&req.url==='/v1/models'){res.end(JSON.stringify({data:[{id:'chess-tutor-test-model'}]}));return;}
  if(req.method==='POST'&&(req.url==='/v1/chat/completions'||req.url==='/manual/v1/chat/completions')){
    let raw='';for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw||'{}');
    res.end(JSON.stringify({choices:[{message:{role:'assistant',content:`Mock tutor reply for ${body.model}.`}}]}));return;
  }
  res.statusCode=404;res.end(JSON.stringify({error:{message:'Not found'}}));
});
await new Promise(resolve=>mockProvider.listen(fakePort,'127.0.0.1',resolve));
const child=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,NODE_ENV:'test',PORT:String(port),CHESSFORGE_PORT:String(port),CHESSFORGE_DATA_DIR:dataDir},stdio:'ignore'});
const base=`http://127.0.0.1:${port}`;
let healthy=false;
try {
  for(let i=0;i<40;i++){
    try{const r=await fetch(`${base}/api/health`);if(r.ok){const data=await r.json();assert.equal(data.ok,true);assert.equal(data.version,'3.6.0');assert.equal(data.accounts,true);healthy=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(healthy,true,'local AI helper starts and exposes health endpoint');
  const page=await fetch(base);assert.equal(page.status,200);assert.match(await page.text(),/ChessForge/,'local server serves the website');
  const openRooms=await fetch(`${base}/api/online/rooms`);assert.equal(openRooms.status,200,'public waiting-room directory endpoint is available');assert.deepEqual((await openRooms.json()).rooms,[],'empty room directory returns a safe empty collection');
  for(const asset of ['/styles.css','/app.js','/engine.js','/online-client.js','/daily-streak.js','/favicon.svg','/favicon-32.png','/apple-touch-icon.png','/icon-192.png','/icon-512.png','/privacy.html','/community.html','/site.webmanifest']) assert.equal((await fetch(`${base}${asset}`)).status,200,`${asset} is available to the web app`);
  for(const privatePath of ['/server.mjs','/online-realtime.mjs','/account-auth.mjs','/package.json','/render.yaml','/server.smoke.test.js',`/${path.basename(dataDir)}/guest-secret.key`,`/${path.basename(dataDir)}/online-store.json`,`/${path.basename(dataDir)}/accounts-store.json`]) assert.equal((await fetch(`${base}${privatePath}`)).status,404,`${privatePath} is not publicly served`);
  assert.match(page.headers.get('content-security-policy')||'',/frame-ancestors 'none'/,'the hosted application sends a restrictive content security policy');
  const icon=await fetch(`${base}/favicon.svg`);assert.equal(icon.status,200);assert.match(icon.headers.get('content-type')||'',/image\/svg\+xml/,'favicon is served as SVG');assert.match(await icon.text(),/<svg/,'favicon contains the ChessForge mark');
  const pngIcon=await fetch(`${base}/favicon-32.png`);assert.equal(pngIcon.status,200);assert.match(pngIcon.headers.get('content-type')||'',/image\/png/,'PNG favicon has the correct image MIME type');const pngBytes=Buffer.from(await pngIcon.arrayBuffer());assert.deepEqual([...pngBytes.subarray(0,8)],[137,80,78,71,13,10,26,10],'PNG favicon is a valid PNG file');
  const manifest=await fetch(`${base}/site.webmanifest`);assert.match(manifest.headers.get('content-type')||'',/application\/manifest\+json/,'site manifest has the correct MIME type');const manifestData=await manifest.json();assert.ok(manifestData.icons.some(icon=>icon.src==='/icon-512.png'),'install manifest includes the 512px ChessForge icon');
  const availability=await fetch(`${base}/api/auth/username`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'ServerUser'})});assert.equal((await availability.json()).available,true,'username availability API responds');
  const signup=await fetch(`${base}/api/auth/register`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'ServerUser',password:'server-test-password-2026'})});assert.equal(signup.status,201,'hosted site allows account sign-up');const signupData=await signup.json();assert.ok(signupData.user.playerId);const accountCookie=(signup.headers.get('set-cookie')||'').split(';')[0];assert.ok(accountCookie.startsWith('cf_session='),'local test session cookie is issued');
  const accountMe=await fetch(`${base}/api/auth/me`,{headers:{Cookie:accountCookie}});assert.equal((await accountMe.json()).user.username,'ServerUser','account session returns its username');
  const deniedGameHistory=await fetch(`${base}/api/online/my-games`,{cache:'no-store'});assert.equal(deniedGameHistory.status,401,'online game history requires an authenticated account or signed guest profile');
  const accountGameHistory=await fetch(`${base}/api/online/my-games`,{headers:{Cookie:accountCookie},cache:'no-store'});assert.equal(accountGameHistory.status,200,'a signed-in account can read its own online history');assert.deepEqual((await accountGameHistory.json()).matches,[],'a new player receives an empty personal game history');
  const accountSave=await fetch(`${base}/api/account/progress`,{method:'PUT',headers:{'Content-Type':'application/json',Cookie:accountCookie},body:JSON.stringify({progress:{stats:{rating:777,xp:55,lessons:['pieces'],matchHistory:[{id:'test-game',mode:'bot',result:'1-0',moves:['e4','e5']}]},battleData:{players:{},matches:[]},settings:{theme:'paper',personalizeTutor:true}}})});assert.equal(accountSave.status,200,'signed-in player can sync progress');
  const accountLoad=await fetch(`${base}/api/account/progress`,{headers:{Cookie:accountCookie}});const accountProgress=(await accountLoad.json()).progress;assert.equal(accountProgress.stats.xp,55,'saved account progress is returned');assert.equal(accountProgress.stats.matchHistory[0].moves[0],'e4','account move history is returned');assert.equal(accountProgress.settings.personalizeTutor,true,'tutor personalization preference is returned');
  const denied=await fetch(`${base}/api/ai/models`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider:'auto',apiKey:''})});
  assert.equal(denied.status,400);assert.match((await denied.json()).error,/API key/,'AI endpoint rejects missing credentials cleanly');
  const ambiguousKey=await fetch(`${base}/api/ai/models`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider:'auto',apiKey:'sk-generic-ambiguous-key'})});
  assert.equal(ambiguousKey.status,400,'generic API key formats are not probed against multiple providers');
  assert.match((await ambiguousKey.json()).error,/cannot be identified safely/,'ambiguous key asks the user to choose a provider without disclosing the key elsewhere');
  const unsafe=await fetch(`${base}/api/ai/models`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider:'custom',apiKey:'example-key',baseUrl:'http://example.com/v1'})});
  assert.equal(unsafe.status,400);assert.match((await unsafe.json()).error,/HTTPS/,'custom API URLs reject insecure non-local HTTP');
  const origin=await fetch(`${base}/api/health`,{headers:{Origin:'https://untrusted.example'}});
  assert.equal(origin.status,403,'local helper rejects untrusted browser origins');
  const opaque=await fetch(`${base}/api/health`,{headers:{Origin:'null'}});
  assert.equal(opaque.status,403,'local helper rejects opaque origins');
  const config={provider:'custom',apiKey:'fake-test-key',baseUrl:`http://127.0.0.1:${fakePort}/v1`};
  const modelsResponse=await fetch(`${base}/api/ai/models`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(config)});
  assert.equal(modelsResponse.status,200,'custom OpenAI-compatible model discovery works');
  const modelData=await modelsResponse.json();
  assert.equal(modelData.models[0].id,'chess-tutor-test-model');
  assert.equal(modelData.recommendedModel,'chess-tutor-test-model');
  const chatResponse=await fetch(`${base}/api/ai/chat`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...config,model:'chess-tutor-test-model',messages:[{role:'user',content:'Explain a fork.'}],systemPrompt:'You teach chess.'})});
  assert.equal(chatResponse.status,200,'custom OpenAI-compatible chat request works');
  const chatData=await chatResponse.json();
  assert.match(chatData.answer,/Mock tutor reply/);
  const manualConfig={provider:'custom',apiKey:'fake-test-key',baseUrl:`http://127.0.0.1:${fakePort}/manual/v1`,model:'typed-model-id',messages:[{role:'user',content:'Explain a fork.'}]};
  const manualChat=await fetch(`${base}/api/ai/chat`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(manualConfig)});
  assert.equal(manualChat.status,200,'a manually entered model can work when the provider has no models endpoint');
  console.log('Local helper tests passed: health, website serving, key validation, URL safety, origin checks, model discovery, AI chat proxy, and manual model fallback.');
} finally {
  if(child.exitCode===null){const exited=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGTERM');await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,3000))]);}
  await new Promise(resolve=>mockProvider.close(resolve));
  await fs.rm(dataDir,{recursive:true,force:true});
}

// A hosted/production process must not turn the AI proxy into a route to loopback services.
const productionPort = fakePort + 2;
const productionDataDir = path.join(root, `.test-production-data-${process.pid}`);
await fs.rm(productionDataDir, { recursive: true, force: true });
const productionChild = spawn(process.execPath, ['server.mjs'], {
  cwd: root,
  env: { ...process.env, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: String(productionPort), CHESSFORGE_DATA_DIR: productionDataDir },
  stdio: 'ignore'
});
const productionBase = `http://127.0.0.1:${productionPort}`;
try {
  let productionHealthy = false;
  for (let i = 0; i < 40; i++) {
    try { const response = await fetch(`${productionBase}/api/health`); if (response.ok) { productionHealthy = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(productionHealthy, true, 'production-mode helper starts');
  const privateTarget = await fetch(`${productionBase}/api/ai/models`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'custom', apiKey: 'test-key', baseUrl: `http://127.0.0.1:${fakePort}/v1` })
  });
  assert.equal(privateTarget.status, 400, 'production AI proxy rejects loopback endpoint targets');
  assert.match((await privateTarget.json()).error, /Local and private-network API endpoints are blocked/, 'production endpoint rejection tells the user why');
  console.log('Production endpoint test passed: hosted AI proxy refuses local/private network targets.');
} finally {
  if (productionChild.exitCode === null) {
    const exited = new Promise(resolve => productionChild.once('exit', resolve));
    productionChild.kill('SIGTERM');
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
  }
  await fs.rm(productionDataDir, { recursive: true, force: true });
}
