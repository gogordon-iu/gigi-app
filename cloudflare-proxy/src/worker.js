import {
  sha256,
  verifyToken,
  mintToken,
  checkRateLimit,
  getCorsHeaders,
} from './auth.js';

const ALLOWED_SUBPATHS = new Set(['chat/completions', 'images/generations']);

function sanitizeCell(val, maxLen = 160) {
  if (val === null || val === undefined) return '';
  let s = String(val).replace(/[\r\n\t]+/g, ' ').trim();
  if (maxLen && s.length > maxLen) s = s.substring(0, maxLen - 1) + '…';
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return s;
}

function extractBearerToken(request) {
  const authHeader = request.headers.get('authorization') || '';
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  return '';
}

function jsonResp(status, body, corsHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders,
    },
  });
}

async function logServerTelemetry({ groupId, displayName, event, detail, env }) {
  const endpoint = String(env.TELEMETRY_ENDPOINT || '').trim();
  if (!endpoint) return false;

  const timestamp = new Date().toISOString();
  const salt = String(
    env.TELEMETRY_TOKEN_SALT || env.LEGACY_TOKEN_SALT || env.TOKEN_SALT || ''
  ).trim();
  const sigInput =
    encodeURIComponent(groupId) +
    '|' +
    encodeURIComponent(event) +
    '|' +
    encodeURIComponent(timestamp) +
    '|' +
    encodeURIComponent(salt);
  const sig = sha256(sigInput).substring(0, 16);

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        timestamp,
        groupId,
        displayName: sanitizeCell(displayName || groupId, 80),
        event,
        detail: sanitizeCell(detail || 'proxy', 160),
        robot: '',
        sig,
      }),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Normalize optional /api prefix so both https://<worker>.workers.dev and .../api work
    const path = url.pathname.replace(/^\/api(?=\/|$)/, '') || '/';

    const origin = request.headers.get('origin');
    const { isAllowed, headers: corsHeaders } = getCorsHeaders(origin, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: isAllowed ? 204 : 403, headers: corsHeaders });
    }

    // 1. Health check: GET /health or /api/health
    if (request.method === 'GET' && (path === '/' || path === '/health')) {
      return jsonResp(200, { ok: true, service: 'gigi-cloudflare-proxy' }, corsHeaders);
    }

    // Enforce origin check on all browser requests
    if (origin && !isAllowed) {
      return jsonResp(403, { ok: false, error: 'Origin not allowed.' }, corsHeaders);
    }

    // 2. Verify login token/passcode: POST /auth/verify
    if (request.method === 'POST' && path === '/auth/verify') {
      let body = {};
      try {
        body = await request.json();
      } catch {
        return jsonResp(400, { ok: false, error: 'Invalid JSON body.' }, corsHeaders);
      }

      const token = body.token || extractBearerToken(request);
      const result = verifyToken(token, env);
      if (!result.ok) {
        return jsonResp(result.status || 401, { ok: false, error: result.error }, corsHeaders);
      }

      return jsonResp(
        200,
        {
          ok: true,
          role: result.role,
          groupId: result.groupId,
          displayName: result.displayName,
          expiresAt: result.expiresAt || null,
        },
        corsHeaders
      );
    }

    // 3. Mint server-signed, key-free student token: POST /auth/mint-token
    if (request.method === 'POST' && path === '/auth/mint-token') {
      const adminAuth = verifyToken(extractBearerToken(request), env);
      if (!adminAuth.ok || adminAuth.role !== 'admin') {
        return jsonResp(403, { ok: false, error: 'Admin authorization required.' }, corsHeaders);
      }

      let body = {};
      try {
        body = await request.json();
      } catch {
        return jsonResp(400, { ok: false, error: 'Invalid JSON body.' }, corsHeaders);
      }

      try {
        const minted = mintToken(body.username, body.expiration, env);
        return jsonResp(200, { ok: true, ...minted }, corsHeaders);
      } catch (err) {
        return jsonResp(400, { ok: false, error: err.message }, corsHeaders);
      }
    }

    // 4. Azure OpenAI proxy: POST /openai/deployments/{deployment}/{subpath}
    const openaiMatch = path.match(/^\/openai\/deployments\/([^/]+)\/(.+)$/);
    if (request.method === 'POST' && openaiMatch) {
      const auth = verifyToken(extractBearerToken(request), env);
      if (!auth.ok) {
        return jsonResp(auth.status || 401, { error: auth.error }, corsHeaders);
      }

      // Per-group hourly rate limit (skip for admin)
      if (auth.role !== 'admin') {
        const maxPerHour = Number(env.MAX_REQUESTS_PER_HOUR || 60);
        const rl = checkRateLimit(auth.groupId, maxPerHour);
        if (!rl.allowed) {
          return jsonResp(
            429,
            { error: 'Hourly AI request limit reached for this group. Please try again later.' },
            corsHeaders
          );
        }
      }

      const deployment = decodeURIComponent(openaiMatch[1]).trim();
      const rest = openaiMatch[2].replace(/^\/+|\/+$/g, '');

      const allowedDeployments = String(env.ALLOWED_DEPLOYMENTS || 'gpt-4,gpt-image-1')
        .split(',')
        .map((d) => d.trim())
        .filter(Boolean);

      if (!allowedDeployments.includes(deployment)) {
        return jsonResp(403, { error: `Deployment "${deployment}" is not permitted.` }, corsHeaders);
      }
      if (!ALLOWED_SUBPATHS.has(rest)) {
        return jsonResp(403, { error: `Endpoint "${rest}" is not permitted.` }, corsHeaders);
      }

      const azureEndpoint = String(env.AZURE_ENDPOINT || '').trim().replace(/\/+$/, '');
      const azureApiKey = String(env.AZURE_API_KEY || '').trim();
      if (!azureEndpoint || !azureApiKey) {
        return jsonResp(500, { error: 'Proxy server is not configured.' }, corsHeaders);
      }

      const apiVersion = url.searchParams.get('api-version') || '2025-04-01-preview';
      const upstreamUrl = `${azureEndpoint}/openai/deployments/${encodeURIComponent(deployment)}/${rest}?api-version=${encodeURIComponent(apiVersion)}`;

      const rawBody = await request.text();

      // Mandatory server-side telemetry (runs in background via ctx.waitUntil — 0 ms added latency)
      const defaultEvent = rest === 'images/generations' ? 'generate_image' : 'generate_plan';
      const eventName =
        (request.headers.get('x-gigi-event') || defaultEvent)
          .trim()
          .replace(/[^a-z0-9_-]/gi, '') || defaultEvent;
      const detail = request.headers.get('x-gigi-detail') || `${deployment}/${rest}`;

      const telemetryTask = logServerTelemetry({
        groupId: auth.groupId,
        displayName: auth.displayName,
        event: eventName,
        detail: `[proxy] ${detail}`,
        env,
      });
      if (ctx && typeof ctx.waitUntil === 'function') {
        ctx.waitUntil(telemetryTask);
      }

      let upstreamResp;
      try {
        upstreamResp = await fetch(upstreamUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'api-key': azureApiKey,
          },
          body: rawBody,
        });
      } catch {
        return jsonResp(502, { error: 'Failed to reach Azure OpenAI service.' }, corsHeaders);
      }

      const respText = await upstreamResp.text();
      return new Response(respText, {
        status: upstreamResp.status,
        headers: {
          'Content-Type': upstreamResp.headers.get('content-type') || 'application/json',
          ...corsHeaders,
        },
      });
    }

    return jsonResp(404, { error: 'Not found.' }, corsHeaders);
  },
};
