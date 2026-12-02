import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sha256,
  encrypt,
  verifyToken,
  mintToken,
  checkRateLimit,
  resetRateLimits,
  getCorsHeaders,
} from '../src/auth.js';
import worker from '../src/worker.js';

const BASE_ENV = {
  ADMIN_PASSCODE: 'SuperSecretAdmin!2026',
  TOKEN_SALT: 'server-only-random-salt-xyz',
  ALLOW_LEGACY_TOKENS: 'true',
  LEGACY_TOKEN_SALT: 'gigi-token-salt-2026',
  ALLOWED_GROUPS: '',
  REVOKED_GROUPS: '',
  ALLOWED_ORIGINS: 'https://gogordon-iu.github.io,http://localhost:3000',
  ALLOWED_DEPLOYMENTS: 'gpt-4,gpt-image-1',
};

test('verifyToken accepts valid admin passcode and rejects wrong passcode', () => {
  const ok = verifyToken('SuperSecretAdmin!2026', BASE_ENV);
  assert.equal(ok.ok, true);
  assert.equal(ok.role, 'admin');

  const bad = verifyToken('gigi2026', BASE_ENV);
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 401);
});

test('mintToken creates key-free token accepted by verifyToken', () => {
  const minted = mintToken('Group 1', '2099-12-31', BASE_ENV);
  assert.equal(minted.username, 'group_1');

  const res = verifyToken(minted.token, BASE_ENV, new Date('2026-12-02T00:00:00Z'));
  assert.equal(res.ok, true);
  assert.equal(res.role, 'user');
  assert.equal(res.groupId, 'group_1');
  assert.equal(res.tokenType, 'server');
});

test('verifyToken accepts existing legacy 4-part student tokens during transition', () => {
  const u = 'group_alpha';
  const exp = '2099-12-31';
  const oldKey = 'FAKE_OLD_AZURE_KEY';
  const salt = 'gigi-token-salt-2026';
  const sig = sha256(`${u}|${exp}|${oldKey}|${salt}`).substring(0, 16);
  const legacyToken = encrypt(`${u}|${exp}|${oldKey}|${sig}`, salt);

  const res = verifyToken(legacyToken, BASE_ENV, new Date('2026-12-02T00:00:00Z'));
  assert.equal(res.ok, true);
  assert.equal(res.groupId, 'group_alpha');
  assert.equal(res.tokenType, 'legacy');

  const resDisabled = verifyToken(
    legacyToken,
    { ...BASE_ENV, ALLOW_LEGACY_TOKENS: 'false' },
    new Date('2026-12-02T00:00:00Z')
  );
  assert.equal(resDisabled.ok, false);
});

test('verifyToken enforces expiration, REVOKED_GROUPS, and ALLOWED_GROUPS', () => {
  const expired = mintToken('group_2', '2020-01-01', BASE_ENV);
  const expRes = verifyToken(expired.token, BASE_ENV, new Date('2026-12-02T00:00:00Z'));
  assert.equal(expRes.ok, false);
  assert.match(expRes.error, /expired/i);

  const active = mintToken('group_3', '2099-12-31', BASE_ENV);
  const revokedRes = verifyToken(
    active.token,
    { ...BASE_ENV, REVOKED_GROUPS: 'group_3' },
    new Date('2026-12-02T00:00:00Z')
  );
  assert.equal(revokedRes.ok, false);
  assert.match(revokedRes.error, /revoked/i);

  const notAllowedRes = verifyToken(
    active.token,
    { ...BASE_ENV, ALLOWED_GROUPS: 'group_1,group_2' },
    new Date('2026-12-02T00:00:00Z')
  );
  assert.equal(notAllowedRes.ok, false);
  assert.match(notAllowedRes.error, /allowlist/i);
});

test('checkRateLimit enforces hourly limit per group', () => {
  resetRateLimits();
  assert.equal(checkRateLimit('group_rl', 2, 1000).allowed, true);
  assert.equal(checkRateLimit('group_rl', 2, 2000).allowed, true);
  assert.equal(checkRateLimit('group_rl', 2, 3000).allowed, false);
  assert.equal(checkRateLimit('group_other', 2, 3000).allowed, true);
  assert.equal(checkRateLimit('group_rl', 2, 3000 + 60 * 60 * 1000).allowed, true);
});

test('getCorsHeaders allows only configured origins', () => {
  const ok = getCorsHeaders('https://gogordon-iu.github.io', BASE_ENV);
  assert.equal(ok.isAllowed, true);
  assert.equal(ok.headers['Access-Control-Allow-Origin'], 'https://gogordon-iu.github.io');

  const bad = getCorsHeaders('https://evil-fork.github.io', BASE_ENV);
  assert.equal(bad.isAllowed, false);
  assert.equal(bad.headers['Access-Control-Allow-Origin'], undefined);
});

test('worker handles /health and /auth/verify and blocks unauthorized origins', async () => {
  const healthResp = await worker.fetch(new Request('https://example.workers.dev/health'), BASE_ENV, {});
  assert.equal(healthResp.status, 200);
  const healthJson = await healthResp.json();
  assert.equal(healthJson.ok, true);

  const blockedResp = await worker.fetch(
    new Request('https://example.workers.dev/auth/verify', {
      method: 'POST',
      headers: {
        Origin: 'https://evil-fork.github.io',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token: 'SuperSecretAdmin!2026' }),
    }),
    BASE_ENV,
    {}
  );
  assert.equal(blockedResp.status, 403);

  const okResp = await worker.fetch(
    new Request('https://example.workers.dev/auth/verify', {
      method: 'POST',
      headers: {
        Origin: 'https://gogordon-iu.github.io',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token: 'SuperSecretAdmin!2026' }),
    }),
    BASE_ENV,
    {}
  );
  assert.equal(okResp.status, 200);
  const okJson = await okResp.json();
  assert.equal(okJson.ok, true);
  assert.equal(okJson.role, 'admin');
});
