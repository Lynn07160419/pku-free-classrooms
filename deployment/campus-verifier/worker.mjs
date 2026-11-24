// Stateless network witness. Campus policy and permanent grants stay on ECS.
// ATTESTATION_SECRET is a secret binding, never a value in this source file.
const purpose = 'pku-campus-attestation-v1';
const encoder = new TextEncoder();
const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

async function readSmallJSON(request) {
  const reader = request.body?.getReader();
  if (!reader) throw Error('missing body');
  const chunks = []; let total = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 512) {await reader.cancel(); throw Error('body too large');}
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  const data = new Uint8Array(total); let offset = 0;
  for (const chunk of chunks) {data.set(chunk, offset); offset += chunk.length;}
  return JSON.parse(new TextDecoder('utf-8', {fatal:true,ignoreBOM:false}).decode(data));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const headers = {'Cache-Control':'no-store', 'Content-Type':'application/json; charset=utf-8',
      'X-Content-Type-Options':'nosniff', 'Vary':'Origin'};
    const reply = (status, body) => new Response(JSON.stringify(body), {status, headers});
    if (url.pathname === '/health' && request.method === 'GET') return reply(200, {service:purpose});
    if (url.pathname !== '/attest' || url.search) return reply(404, {error:'not_found'});
    if (!/^https:\/\//.test(env.ALLOWED_ORIGIN || '') || request.headers.get('Origin') !== env.ALLOWED_ORIGIN) {
      return reply(403, {error:'origin_not_allowed'});
    }
    headers['Access-Control-Allow-Origin'] = env.ALLOWED_ORIGIN;
    if (request.method === 'OPTIONS') {
      if (request.headers.get('Access-Control-Request-Method') !== 'POST'
          || (request.headers.get('Access-Control-Request-Headers') || '').toLowerCase().split(',').some(h => h.trim() && h.trim() !== 'content-type')) {
        return reply(403, {error:'preflight_not_allowed'});
      }
      return new Response(null, {status:204, headers:{...headers,
        'Access-Control-Allow-Methods':'POST', 'Access-Control-Allow-Headers':'Content-Type', 'Access-Control-Max-Age':'600'}});
    }
    if (request.method !== 'POST') return reply(405, {error:'method_not_allowed'});
    if (!/^[a-f0-9]{64}$/.test(env.ATTESTATION_SECRET || '')) return reply(503, {error:'not_configured'});
    // Cloudflare supplies this header. Never trust X-Real-IP, X-Forwarded-For,
    // a browser-reported IPv6 address, or the contents of a third-party probe.
    const ip = request.headers.get('CF-Connecting-IP');
    if (!ip || ip.length > 45 || !/^[0-9a-fA-F:.]+$/.test(ip)
        || request.headers.has('CF-Worker') || ip === '2a06:98c0:3600::103') {
      return reply(403, {error:'direct_client_required'});
    }
    try {
      const body = await readSmallJSON(request);
      if (!body || Object.keys(body).length !== 1 || typeof body.nonce !== 'string'
          || !/^[a-f0-9]{64}$/.test(body.nonce)) {
        return reply(400, {error:'invalid_challenge'});
      }
      const now = Math.floor(Date.now() / 1000);
      const payload = base64url(encoder.encode(JSON.stringify({v:1, nonce:body.nonce, ip, iat:now, exp:now+120, aud:env.ALLOWED_ORIGIN})));
      const key = await crypto.subtle.importKey('raw', encoder.encode(env.ATTESTATION_SECRET), {name:'HMAC',hash:'SHA-256'}, false, ['sign']);
      const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(purpose + '.' + payload));
      return reply(200, {token:payload + '.' + base64url(new Uint8Array(mac))});
    } catch {
      return reply(400, {error:'invalid_request'});
    }
  }
};
