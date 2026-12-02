// Pure ESM auth, crypto, rate-limit, and CORS utilities (runs identically in Cloudflare Workers & Node 22)

const BASE64URL_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function sha256(ascii) {
  function rightRotate(value, amount) {
    return (value >>> amount) | (value << (32 - amount));
  }

  const mathPow = Math.pow;
  const maxWord = mathPow(2, 32);
  let i, j;
  let result = '';

  const words = [];
  const asciiLength = ascii.length;

  let hash = [];
  const k = [];
  let primeCounter = 0;

  const isComposite = {};
  for (let candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (i = 0; i < 313; i += candidate) {
        isComposite[i] = 1;
      }
      hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
      k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
    }
  }

  ascii += '\x80';
  while ((ascii.length % 64) - 56) {
    ascii += '\x00';
  }
  for (i = 0; i < ascii.length; i++) {
    j = ascii.charCodeAt(i);
    if (j >> 8) return '';
    words[i >> 2] |= j << (((3 - i) % 4) * 8);
  }
  words[words.length] = ((asciiLength * 8) / maxWord) | 0;
  words[words.length] = (asciiLength * 8) | 0;

  for (j = 0; j < words.length; ) {
    const w = words.slice(j, (j += 16));
    const oldHash = hash.slice(0);
    hash = hash.slice(0, 8);

    for (i = 0; i < 64; i++) {
      let wItem = w[i];
      if (i >= 16) {
        const s0 =
          rightRotate(w[i - 15], 7) ^ rightRotate(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 =
          rightRotate(w[i - 2], 17) ^ rightRotate(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        wItem = w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }

      const temp1 =
        (hash[7] +
          (rightRotate(hash[4], 6) ^
            rightRotate(hash[4], 11) ^
            rightRotate(hash[4], 25)) +
          ((hash[4] & hash[5]) ^ (~hash[4] & hash[6])) +
          k[i] +
          wItem) |
        0;
      const temp2 =
        ((rightRotate(hash[0], 2) ^
          rightRotate(hash[0], 13) ^
          rightRotate(hash[0], 22)) +
          ((hash[0] & hash[1]) ^ (hash[0] & hash[2]) ^ (hash[1] & hash[2]))) |
        0;

      hash = [(temp1 + temp2) | 0].concat(hash);
      hash[4] = (hash[4] + temp1) | 0;
    }

    for (i = 0; i < 8; i++) {
      hash[i] = (hash[i] + oldHash[i]) | 0;
    }
  }

  for (i = 0; i < 8; i++) {
    for (j = 3; j + 1; j--) {
      const b = (hash[i] >> (j * 8)) & 255;
      result += (b < 16 ? '0' : '') + b.toString(16);
    }
  }
  return result;
}

function stringToBytes(str) {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    bytes[i] = str.charCodeAt(i);
  }
  return bytes;
}

function bytesToString(bytes) {
  let str = '';
  for (let i = 0; i < bytes.length; i++) {
    str += String.fromCharCode(bytes[i]);
  }
  return str;
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return bytes;
}

function deriveKeyStream(password, length) {
  const stream = new Uint8Array(length);
  let blockHex = sha256(password);
  let offset = 0;

  while (offset < length) {
    blockHex = sha256(password + blockHex);
    const blockBytes = hexToBytes(blockHex);
    for (let i = 0; i < 32 && offset < length; i++) {
      stream[offset++] = blockBytes[i];
    }
  }
  return stream;
}

function bytesToBase64Url(bytes) {
  let result = '';
  let i = 0;
  const l = bytes.length;
  while (i < l) {
    const b1 = bytes[i++];
    const b2 = i < l ? bytes[i++] : NaN;
    const b3 = i < l ? bytes[i++] : NaN;

    const enc1 = b1 >> 2;
    const enc2 = ((b1 & 3) << 4) | (Number.isNaN(b2) ? 0 : b2 >> 4);
    const enc3 = Number.isNaN(b2)
      ? 64
      : ((b2 & 15) << 2) | (Number.isNaN(b3) ? 0 : b3 >> 6);
    const enc4 = Number.isNaN(b3) ? 64 : b3 & 63;

    result += BASE64URL_CHARS[enc1] + BASE64URL_CHARS[enc2];
    if (enc3 !== 64) result += BASE64URL_CHARS[enc3];
    if (enc4 !== 64) result += BASE64URL_CHARS[enc4];
  }
  return result;
}

function base64UrlToBytes(base64) {
  const lookup = new Uint8Array(256);
  for (let i = 0; i < BASE64URL_CHARS.length; i++) {
    lookup[BASE64URL_CHARS.charCodeAt(i)] = i;
  }

  const len = Math.floor((base64.length * 3) / 4);
  const bytes = new Uint8Array(len);

  let i = 0;
  let p = 0;
  const l = base64.length;
  while (i < l) {
    const enc1 = lookup[base64.charCodeAt(i++)];
    const enc2 = lookup[base64.charCodeAt(i++)];
    const enc3 = i < l ? lookup[base64.charCodeAt(i++)] : 64;
    const enc4 = i < l ? lookup[base64.charCodeAt(i++)] : 64;

    bytes[p++] = (enc1 << 2) | (enc2 >> 4);
    if (enc3 !== 64) {
      bytes[p++] = ((enc2 & 15) << 4) | (enc3 >> 2);
      if (enc4 !== 64) {
        bytes[p++] = ((enc3 & 3) << 6) | enc4;
      }
    }
  }
  return bytes.slice(0, p);
}

export function encrypt(plaintext, password) {
  const plainBytes = stringToBytes(plaintext);
  const stream = deriveKeyStream(password, plainBytes.length);
  const cipherBytes = new Uint8Array(plainBytes.length);
  for (let i = 0; i < plainBytes.length; i++) {
    cipherBytes[i] = plainBytes[i] ^ stream[i];
  }
  return bytesToBase64Url(cipherBytes);
}

export function decrypt(ciphertext, password) {
  const cipherBytes = /^[0-9a-fA-F]+$/.test(ciphertext)
    ? hexToBytes(ciphertext)
    : base64UrlToBytes(ciphertext);

  const stream = deriveKeyStream(password, cipherBytes.length);
  const plainBytes = new Uint8Array(cipherBytes.length);
  for (let i = 0; i < cipherBytes.length; i++) {
    plainBytes[i] = cipherBytes[i] ^ stream[i];
  }
  return bytesToString(plainBytes);
}

export function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function normalizeGroupId(rawName) {
  const cleaned = String(rawName || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_-]/g, '');
  return cleaned || 'unknown_group';
}

export function formatGroupDisplayName(groupIdOrName) {
  const trimmed = String(groupIdOrName || '').trim();
  if (!trimmed) return 'Unknown Group';
  return trimmed
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function parseCsvSet(raw) {
  return new Set(
    String(raw || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

function tryValidateWithSalt(trimmed, salt, isLegacy, env, now) {
  if (!salt) return null;

  let decrypted = trimmed;
  if (!trimmed.includes('|')) {
    try {
      decrypted = decrypt(trimmed, salt);
    } catch {
      return null;
    }
  }

  const parts = decrypted.split('|');
  let username = '';
  let expiration = '';
  let validSig = false;

  if (parts.length === 4) {
    // Legacy 4-part token: username|expiration|embeddedKey|sig(16)
    // embeddedKey is intentionally ignored — Azure key comes ONLY from Cloudflare secrets!
    const [u, exp, embeddedKey, sig] = parts;
    const expectedSig = sha256(`${u}|${exp}|${embeddedKey}|${salt}`).substring(0, 16);
    if (constantTimeEqual(sig, expectedSig)) {
      username = u;
      expiration = exp;
      validSig = true;
    }
  } else if (parts.length === 3) {
    // 3-part key-free token: username|expiration|sig(full or 16)
    const [u, exp, sig] = parts;
    const fullExpected = sha256(`${u}|${exp}|${salt}`);
    if (
      constantTimeEqual(sig, fullExpected) ||
      constantTimeEqual(sig, fullExpected.substring(0, 16))
    ) {
      username = u;
      expiration = exp;
      validSig = true;
    }
  }

  if (!validSig) return null;

  const expDate = new Date(expiration);
  if (Number.isNaN(expDate.getTime()) || expDate < now) {
    return { ok: false, status: 403, error: 'Access Denied: This token has expired.' };
  }

  const groupId = normalizeGroupId(username);
  const revoked = parseCsvSet(env.REVOKED_GROUPS);
  if (revoked.has(groupId) || revoked.has(username.trim().toLowerCase())) {
    return { ok: false, status: 403, error: 'Access Denied: This account has been revoked.' };
  }

  const allowed = parseCsvSet(env.ALLOWED_GROUPS);
  if (allowed.size > 0 && !allowed.has(groupId) && !allowed.has(username.trim().toLowerCase())) {
    return {
      ok: false,
      status: 403,
      error: 'Access Denied: Group is not on the active allowlist.',
    };
  }

  return {
    ok: true,
    role: 'user',
    groupId,
    displayName: formatGroupDisplayName(username),
    expiresAt: expiration,
    tokenType: isLegacy ? 'legacy' : 'server',
  };
}

export function verifyToken(rawToken, env = {}, now = new Date()) {
  const trimmed = String(rawToken || '').trim();
  if (!trimmed) {
    return { ok: false, status: 401, error: 'Missing authentication token.' };
  }

  const adminPasscode = String(env.ADMIN_PASSCODE || '').trim();
  if (adminPasscode && constantTimeEqual(trimmed, adminPasscode)) {
    return {
      ok: true,
      role: 'admin',
      groupId: 'admin',
      displayName: 'Admin',
      tokenType: 'admin',
    };
  }

  // 1. Primary server-only salt
  const primarySalt = String(env.TOKEN_SALT || '').trim();
  const primaryResult = tryValidateWithSalt(trimmed, primarySalt, false, env, now);
  if (primaryResult) return primaryResult;

  // 2. Zero-disruption transition: accept existing legacy student tokens
  const allowLegacy = String(env.ALLOW_LEGACY_TOKENS || 'false').toLowerCase() === 'true';
  const legacySalt = String(env.LEGACY_TOKEN_SALT || '').trim();
  if (allowLegacy && legacySalt && legacySalt !== primarySalt) {
    const legacyResult = tryValidateWithSalt(trimmed, legacySalt, true, env, now);
    if (legacyResult) return legacyResult;
  }

  return { ok: false, status: 401, error: 'Access Denied: Invalid Passcode or Token.' };
}

export function mintToken(username, expiration, env = {}) {
  const salt = String(env.TOKEN_SALT || '').trim();
  if (!salt) {
    throw new Error('Server TOKEN_SALT is not configured.');
  }
  const cleanUser = normalizeGroupId(username);
  const expDate = new Date(expiration);
  if (!expiration || Number.isNaN(expDate.getTime())) {
    throw new Error('Invalid expiration date (expected YYYY-MM-DD).');
  }
  const sig = sha256(`${cleanUser}|${expiration}|${salt}`).substring(0, 16);
  const rawToken = `${cleanUser}|${expiration}|${sig}`;
  return {
    username: cleanUser,
    expiration,
    token: encrypt(rawToken, salt),
  };
}

// Per-isolate sliding-window rate limiter (1 hour window)
const rateBuckets = new Map();

export function checkRateLimit(groupId, maxPerHour = 60, nowMs = Date.now()) {
  const limit = Number(maxPerHour);
  if (!Number.isFinite(limit) || limit <= 0) {
    return { allowed: true, remaining: Infinity };
  }
  const windowMs = 60 * 60 * 1000;
  const cutoff = nowMs - windowMs;
  const existing = (rateBuckets.get(groupId) || []).filter((ts) => ts > cutoff);
  if (existing.length >= limit) {
    rateBuckets.set(groupId, existing);
    return { allowed: false, remaining: 0 };
  }
  existing.push(nowMs);
  rateBuckets.set(groupId, existing);
  return { allowed: true, remaining: limit - existing.length };
}

export function resetRateLimits() {
  rateBuckets.clear();
}

export function getCorsHeaders(requestOrigin, env = {}) {
  const allowedList = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  const normalizedOrigin = String(requestOrigin || '').trim().replace(/\/+$/, '');
  const isAllowed =
    allowedList.length === 0 ||
    allowedList.includes('*') ||
    (normalizedOrigin && allowedList.includes(normalizedOrigin));

  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Gigi-Event, X-Gigi-Detail',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };

  if (isAllowed && normalizedOrigin) {
    headers['Access-Control-Allow-Origin'] = normalizedOrigin;
  } else if (allowedList.includes('*')) {
    headers['Access-Control-Allow-Origin'] = '*';
  }

  return { isAllowed, headers };
}
