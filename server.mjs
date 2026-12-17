import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachOnlineMultiplayer } from './online-realtime.mjs';
import { assertPublicEndpoint } from './network-safety.mjs';
import { candidatesForApiKey } from './provider-detection.mjs';
import { createAccountService } from './account-auth.mjs';
import { prepareDataDirectory } from './data-directory.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const storage = await prepareDataDirectory(process.env.CHESSFORGE_DATA_DIR || path.join(ROOT, 'data'));
const DATA_DIR = storage.path;
if (storage.fallback) console.warn(`[storage] ${storage.requested} is not writable (${storage.reason}); using temporary storage at ${DATA_DIR}. Data on this free instance may be lost when Render replaces the container.`);
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || process.env.CHESSFORGE_PORT || 4173);
const MAX_BODY = 1024 * 1024;
const MIME = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.webmanifest':'application/manifest+json; charset=utf-8' };
const PUBLIC_FILES = new Set(['/index.html', '/styles.css', '/app.js', '/engine.js', '/online-client.js', '/daily-streak.js', '/favicon.svg', '/favicon-32.png', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/site.webmanifest', '/privacy.html', '/community.html']);

const PROVIDERS = {
  openai: { label:'OpenAI', kind:'openai', base:'https://api.openai.com/v1' },
  anthropic: { label:'Anthropic', kind:'anthropic', base:'https://api.anthropic.com/v1' },
  gemini: { label:'Google Gemini', kind:'gemini', base:'https://generativelanguage.googleapis.com/v1beta' },
  openrouter: { label:'OpenRouter', kind:'openai', base:'https://openrouter.ai/api/v1' },
  groq: { label:'Groq', kind:'openai', base:'https://api.groq.com/openai/v1' },
  together: { label:'Together AI', kind:'openai', base:'https://api.together.xyz/v1' },
  deepseek: { label:'DeepSeek', kind:'openai', base:'https://api.deepseek.com/v1' },
  mistral: { label:'Mistral', kind:'openai', base:'https://api.mistral.ai/v1' },
  xai: { label:'xAI', kind:'openai', base:'https://api.x.ai/v1' },
  cerebras: { label:'Cerebras', kind:'openai', base:'https://api.cerebras.ai/v1' },
  fireworks: { label:'Fireworks AI', kind:'openai', base:'https://api.fireworks.ai/inference/v1' },
  perplexity: { label:'Perplexity', kind:'openai', base:'https://api.perplexity.ai' },
  ollama: { label:'Ollama (local)', kind:'ollama', base:'http://127.0.0.1:11434' },
  custom: { label:'Custom OpenAI-compatible API', kind:'openai', base:'' }
};

function json(res, status, data, origin='', extraHeaders={}) {
  res.writeHead(status, {
    'Content-Type':'application/json; charset=utf-8',
    'Cache-Control':'no-store',
    'Access-Control-Allow-Origin': origin,
    'Vary':'Origin',
    'Access-Control-Allow-Methods':'GET,POST,PUT,OPTIONS',
    'Access-Control-Allow-Headers':'Content-Type',
    ...extraHeaders
  });
  res.end(JSON.stringify(data));
}
function allowedOrigin(origin, req) {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    if (req?.headers?.host && parsed.host === req.headers.host) return true;
    const allowed = String(process.env.CHESSFORGE_ALLOWED_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean);
    return allowed.includes(parsed.origin);
  } catch { return false; }
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw='';
    req.on('data', chunk => { raw += chunk; if (raw.length > MAX_BODY) { reject(new Error('Request is too large.')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { reject(new Error('Request body must be valid JSON.')); } });
    req.on('error', reject);
  });
}
function cleanBase(value) {
  return String(value || '').trim().replace(/\/+$/, '').replace(/\/(?:chat\/completions|models)$/i, '');
}
function safeCustomBase(value) {
  const url = new URL(cleanBase(value));
  const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error('Custom API URLs must use HTTPS. HTTP is allowed only for localhost services such as Ollama.');
  if (url.username || url.password) throw new Error('Do not put credentials inside the API URL. Use the API key field.');
  return url.toString().replace(/\/$/, '');
}
function modelEndpoint(profile, base) {
  if (profile.kind === 'anthropic') return `${base}/models?limit=100`;
  if (profile.kind === 'gemini') return `${base}/models`;
  if (profile.kind === 'ollama') return `${base}/api/tags`;
  return `${base}/models`;
}
function headersFor(profile, key) {
  if (profile.kind === 'anthropic') return { 'x-api-key':key, 'anthropic-version':'2023-06-01' };
  if (profile.kind === 'gemini' || profile.kind === 'ollama') return {};
  const headers = { Authorization:`Bearer ${key}` };
  if (profile.id === 'openrouter') { headers['HTTP-Referer'] = `http://${HOST}:${PORT}`; headers['X-Title'] = 'ChessForge'; }
  return headers;
}
function readModels(profile, data) {
  let rows=[];
  if (profile.kind === 'gemini') rows = data.models || [];
  else if (profile.kind === 'ollama') rows = data.models || [];
  else rows = data.data || data.models || [];
  return rows.map(row => {
    const id = String(row.id || row.name || '');
    const name = String(row.display_name || row.displayName || row.name || id);
    return { id:id.replace(/^models\//,''), name, methods:row.supportedGenerationMethods||[] };
  }).filter(row => {
    if (!row.id) return false;
    if (profile.kind === 'gemini') return row.methods.includes('generateContent');
    return !/(embedding|moderation|whisper|tts|speech|image|vision|rerank)/i.test(row.id);
  }).map(({id,name})=>({id,name}));
}
function preferredModel(models, profile) {
  const ids = models.map(x => x.id);
  const preferred = profile.kind === 'gemini'
    ? ['gemini-2.5-flash','gemini-2.0-flash','gemini-2.5-pro','gemini-1.5-flash']
    : profile.kind === 'anthropic'
      ? ['claude-3-5-haiku','claude-3-5-sonnet','claude-3-haiku','claude-sonnet']
      : profile.kind === 'ollama'
        ? ['qwen2.5:7b','llama3.1:8b','llama3:8b','mistral:7b']
        : ['gpt-4.1-mini','gpt-4o-mini','gpt-4.1','gpt-4o','claude','llama-3.3-70b','deepseek-chat'];
  for (const wanted of preferred) { const found = ids.find(id => id.toLowerCase().includes(wanted.toLowerCase())); if (found) return found; }
  return ids[0] || '';
}
async function getModels(profile, base, key, timeout=7000) {
  if (profile.id === 'custom' || profile.kind === 'ollama') await assertPublicEndpoint(base, { allowLocal: process.env.NODE_ENV !== 'production' });
  const url = modelEndpoint(profile, base) + (profile.kind==='gemini' ? `?key=${encodeURIComponent(key)}` : '');
  const response = await fetch(url, { headers:headersFor(profile,key), signal:AbortSignal.timeout(timeout) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || data.message || `${profile.label} returned HTTP ${response.status}.`);
  const models = readModels(profile,data);
  if (!models.length) throw new Error(`${profile.label} did not return any chat models.`);
  return models;
}
async function resolveProvider(providerId, key, baseInput) {
  if (!key && providerId !== 'ollama') throw new Error('Add an API key first. Ollama can run locally without a key.');
  const ids = providerId === 'auto' ? candidatesForApiKey(key,baseInput) : [providerId];
  if (providerId === 'auto' && !ids.length) {
    throw new Error('This key format cannot be identified safely. Select its provider in Settings, or enter the provider OpenAI-compatible API base URL. Ambiguous keys are never sent to multiple services.');
  }
  const failures=[];
  for (const id of ids) {
    const base = id==='custom' ? safeCustomBase(baseInput) : (id==='ollama' && baseInput ? safeCustomBase(baseInput) : PROVIDERS[id]?.base);
    const profile = id==='custom' ? { ...PROVIDERS.custom, id:'custom' } : PROVIDERS[id];
    if (!profile || !base) continue;
    try { const models=await getModels(profile,base,key,id==='custom'?5000:3200); return { id, profile, base, models, recommendedModel:preferredModel(models,profile) }; }
    catch(error) { failures.push(`${profile.label}: ${error.message}`); }
  }
  const detail = failures.slice(0,3).join(' · ');
  throw new Error(`Could not identify a working provider or load its models. Check the key, provider, endpoint, and internet connection. ${detail}`);
}
function resolveManualProvider(providerId, key, baseInput) {
  const id = providerId === 'auto' && baseInput ? 'custom' : providerId;
  const profile = id === 'custom' ? { ...PROVIDERS.custom, id:'custom' } : PROVIDERS[id];
  if (!profile) throw new Error('For a provider not listed here, enter its OpenAI-compatible HTTPS base URL and choose Custom.');
  if (!key && id !== 'ollama') throw new Error('Add an API key first.');
  const base = id === 'custom' ? safeCustomBase(baseInput) : (id === 'ollama' && baseInput ? safeCustomBase(baseInput) : profile.base);
  if (!base) throw new Error('Enter the custom API base URL.');
  return { id, profile, base, models:[], recommendedModel:'' };
}

function normalizeMessages(messages) {
  return (Array.isArray(messages)?messages:[]).filter(m=>['user','assistant'].includes(m.role)&&typeof m.content==='string').slice(-18).map(m=>({role:m.role,content:m.content.slice(0,7000)}));
}
async function askProvider(resolved, key, model, messages, systemPrompt) {
  const { id, profile, base } = resolved;
  if (id === 'custom' || profile.kind === 'ollama') await assertPublicEndpoint(base, { allowLocal: process.env.NODE_ENV !== 'production' });
  const chatMessages=normalizeMessages(messages);
  if (!chatMessages.length) throw new Error('Write a question for the chess tutor first.');
  let url, headers, body;
  if (profile.kind==='anthropic') {
    url=`${base}/messages`;headers={ 'Content-Type':'application/json', 'x-api-key':key, 'anthropic-version':'2023-06-01' };
    body={model,max_tokens:1000,system:systemPrompt||'You are a helpful chess tutor.',messages:chatMessages.map(m=>({role:m.role==='assistant'?'assistant':'user',content:m.content}))};
  } else if (profile.kind==='gemini') {
    url=`${base}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;headers={'Content-Type':'application/json'};
    body={systemInstruction:{parts:[{text:systemPrompt||'You are a helpful chess tutor.'}]},contents:chatMessages.map(m=>({role:m.role==='assistant'?'model':'user',parts:[{text:m.content}]})),generationConfig:{temperature:.55,maxOutputTokens:1000}};
  } else if (profile.kind==='ollama') {
    url=`${base}/api/chat`;headers={'Content-Type':'application/json'};
    body={model,stream:false,messages:[{role:'system',content:systemPrompt||'You are a helpful chess tutor.'},...chatMessages],options:{temperature:.55}};
  } else {
    url=`${base}/chat/completions`;headers={'Content-Type':'application/json',...headersFor(profile,key)};
    body={model,messages:[{role:'system',content:systemPrompt||'You are a helpful chess tutor.'},...chatMessages],temperature:.55,max_tokens:1000};
  }
  const response=await fetch(url,{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
  const data=await response.json().catch(()=>({}));
  if(!response.ok) throw new Error(data.error?.message||data.message||`${profile.label} returned HTTP ${response.status}.`);
  let answer='';
  if(profile.kind==='anthropic') answer=(data.content||[]).filter(x=>x.type==='text').map(x=>x.text).join('\n');
  else if(profile.kind==='gemini') answer=(data.candidates?.[0]?.content?.parts||[]).map(x=>x.text||'').join('\n');
  else if(profile.kind==='ollama') answer=data.message?.content||'';
  else { const content=data.choices?.[0]?.message?.content; answer=Array.isArray(content)?content.map(x=>x.text||'').join('\n'):String(content||''); }
  if(!answer.trim()) throw new Error('The provider returned an empty answer. Try another model.');
  return { answer, provider:profile.label, providerId:id, model };
}

let online = null;
const accounts = await createAccountService({
  dataDir: DATA_DIR,
  production: process.env.NODE_ENV === 'production',
  onDeletePlayer: async playerId => online?.deletePlayerData(playerId)
});

const server=http.createServer(async(req,res)=>{
  const origin=req.headers.origin||'';
  if(!allowedOrigin(origin,req)){res.writeHead(403,{'Content-Type':'text/plain'});res.end('Origin not allowed');return;}
  if(req.method==='OPTIONS'){res.writeHead(204,{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'GET,POST,OPTIONS','Access-Control-Allow-Headers':'Content-Type','Vary':'Origin'});res.end();return;}
  const url=new URL(req.url,`http://${HOST}:${PORT}`);
  if(await accounts.handleHttp(req,res,url,origin)) return;
  if(req.method==='GET' && url.pathname==='/api/health') return json(res,200,{ok:true,app:'ChessForge',version:'3.6.0',accounts:true},origin);
  if(await online.handleHttp(req,res,url)) return;
  if(req.method==='POST' && (url.pathname==='/api/ai/models'||url.pathname==='/api/ai/chat')){
    try{
      const input=await readBody(req),key=String(input.apiKey||'').trim(),provider=String(input.provider||'auto'),baseInput=String(input.baseUrl||'').trim();
      let resolved;
      try { resolved=await resolveProvider(provider,key,baseInput); }
      catch(error) {
        if(url.pathname==='/api/ai/models'||!String(input.model||'').trim()) throw error;
        resolved=resolveManualProvider(provider,key,baseInput);
      }
      if(url.pathname==='/api/ai/models') return json(res,200,{provider:resolved.id,providerName:resolved.profile.label,models:resolved.models,recommendedModel:resolved.recommendedModel},origin);
      const model=String(input.model||resolved.recommendedModel||'').trim();
      if(!model) throw new Error('No chat model is available. Detect models first or enter a model name.');
      const result=await askProvider(resolved,key,model,input.messages,input.systemPrompt);
      return json(res,200,result,origin);
    }catch(error){return json(res,400,{error:error.message||'AI request failed.'},origin);}
  }
  if(req.method==='GET'){
    let requested;
    try { requested=decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname); }
    catch { res.writeHead(400);res.end('Bad path');return; }
    // Serve only front-end assets. Never expose source maps, server code, package
    // metadata, tests, environment files, persisted profiles, or guest secrets.
    if(!PUBLIC_FILES.has(requested)){res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'});res.end('File not found.');return;}
    const resolved=path.resolve(ROOT,'.'+requested);
    const relativeToData=path.relative(DATA_DIR,resolved);
    const isPrivateData=relativeToData===''||(!relativeToData.startsWith('..'+path.sep)&&relativeToData!=='..'&&!path.isAbsolute(relativeToData));
    if(isPrivateData){res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'});res.end('File not found.');return;}
    fs.readFile(resolved,(error,data)=>{
      if(error){res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'});res.end('File not found.');return;}
      const ext=path.extname(resolved).toLowerCase();
      res.writeHead(200,{
        'Content-Type':MIME[ext]||'application/octet-stream',
        'Cache-Control':ext==='.html'?'no-cache':'public, max-age=300',
        'X-Content-Type-Options':'nosniff',
        'Referrer-Policy':'no-referrer',
        'X-Frame-Options':'DENY',
        'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' wss: ws://localhost:* ws://127.0.0.1:*; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
        ...(process.env.NODE_ENV === 'production' ? { 'Strict-Transport-Security':'max-age=31536000; includeSubDomains' } : {})
      });res.end(data);
    });return;
  }
  res.writeHead(405,{'Content-Type':'text/plain'});res.end('Method not allowed');
});

online = await attachOnlineMultiplayer(server, { root: ROOT, accountService: accounts, dataDir: DATA_DIR });
server.listen(PORT,HOST,()=>console.log(`ChessForge 3.6.0 is running at http://${HOST}:${PORT}`));

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return; shuttingDown = true;
  console.log(`[server] ${signal}: saving online sessions and closing cleanly`);
  const forceExit = setTimeout(() => process.exit(1), 8000); forceExit.unref();
  try { await online.close(); }
  finally { await accounts.close(); server.close(() => { clearTimeout(forceExit); process.exit(0); }); }
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
