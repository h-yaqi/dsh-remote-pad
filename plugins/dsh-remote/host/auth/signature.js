/**
 * Device-key cryptography: P-256 ECDSA (DER signatures), SPKI fingerprints,
 * HTTP request-signature strings, and replay protection.
 *
 * Wire facts (docs/03 §3):
 * - Device public key: SubjectPublicKeyInfo DER, base64url without padding.
 * - Signatures: ECDSA-P-256-SHA256, DER encoded, base64url without padding.
 * - WS challenge: signature over the challenge nonce UTF-8 bytes.
 * - HTTP: `Authorization: DSH1 <deviceId> <unixMs> <nonce> <sig>` over
 *   `DSH1\n<METHOD>\n<path?query>\n<unixMs>\n<nonce>\n<sha256Hex(bodyOrEmpty)>`.
 */

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
} from 'node:crypto';

/** @returns {{privateKey: import('node:crypto').KeyObject, publicKey: import('node:crypto').KeyObject, publicKeyBase64Url: string, privateKeyPem: string}} */
export function generateDeviceKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    publicKey,
    privateKey,
    publicKeyBase64Url: publicKeyToBase64Url(publicKey),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

/**
 * @param {import('node:crypto').KeyObject} publicKey
 * @returns {string} base64url SPKI DER
 */
export function publicKeyToBase64Url(publicKey) {
  return publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
}

/**
 * Load a device public key from its base64url SPKI DER form.
 * @param {unknown} value
 * @returns {import('node:crypto').KeyObject|null}
 */
export function publicKeyFromBase64Url(value) {
  if (typeof value !== 'string' || value.length < 32) return null;
  try {
    return createPublicKey({ key: Buffer.from(value, 'base64url'), format: 'der', type: 'spki' });
  } catch {
    return null;
  }
}

/**
 * Load a PEM private key.
 * @param {string} pem
 * @returns {import('node:crypto').KeyObject|null}
 */
export function privateKeyFromPem(pem) {
  try {
    return createPrivateKey(pem);
  } catch {
    return null;
  }
}

/**
 * @param {Buffer|string} spkiDer
 * @returns {string} base64url sha256 of the SPKI
 */
export function spkiSha256Base64Url(spkiDer) {
  const der = typeof spkiDer === 'string' ? Buffer.from(spkiDer, 'base64url') : spkiDer;
  return createHash('sha256').update(der).digest('base64url');
}

/**
 * Verify a detached ECDSA-P256-SHA256 (DER) signature.
 * @param {{publicKeyBase64Url: string, data: string|Buffer, signatureBase64Url: string}} input
 * @returns {boolean}
 */
export function verifyDetached({ publicKeyBase64Url, data, signatureBase64Url }) {
  const publicKey = publicKeyFromBase64Url(publicKeyBase64Url);
  if (!publicKey) return false;
  try {
    return verify(
      'sha256',
      typeof data === 'string' ? Buffer.from(data, 'utf8') : data,
      { key: publicKey, dsaEncoding: 'der' },
      Buffer.from(String(signatureBase64Url), 'base64url'),
    );
  } catch {
    return false;
  }
}

/**
 * Sign with a device private key (used by tests and the fake-Pad dev client).
 * @param {import('node:crypto').KeyObject} privateKey
 * @param {string|Buffer} data
 * @returns {string} base64url DER signature
 */
export function signDetached(privateKey, data) {
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  return sign('sha256', bytes, { key: privateKey, dsaEncoding: 'der' }).toString('base64url');
}

/**
 * Canonical string covered by an HTTP request signature (docs/03 §3.2).
 * @param {{method: string, path: string, timestamp: number|string, nonce: string, body?: Buffer|string|null}} input
 * @returns {string}
 */
export function httpSignatureString({ method, path, timestamp, nonce, body }) {
  const bodyHash = createHash('sha256').update(normalizeBody(body)).digest('hex');
  return `DSH1\n${String(method).toUpperCase()}\n${path}\n${String(timestamp)}\n${nonce}\n${bodyHash}`;
}

/**
 * @param {Buffer|string|null|undefined} body
 * @returns {Buffer}
 */
function normalizeBody(body) {
  if (body === undefined || body === null) return Buffer.alloc(0);
  return typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
}

/**
 * Verify one HTTP request signature.
 * @param {object} input
 * @param {string} input.publicKeyBase64Url
 * @param {string} input.method
 * @param {string} input.path  raw `path?query` as sent (query params ordered verbatim)
 * @param {number|string} input.timestamp
 * @param {string} input.nonce
 * @param {string} input.signatureBase64Url
 * @param {Buffer|string|null} [input.body]
 * @param {number} [input.now]
 * @param {number} [input.maxSkewMs]
 * @param {{check: (nonce: string, now?: number) => boolean}} [input.nonceCache]
 * @returns {{ok: true} | {ok: false, reason: 'timestamp'|'replay'|'signature'|'invalid'}}
 */
export function verifyHttpSignature(input) {
  const now = input.now ?? Date.now();
  const maxSkewMs = input.maxSkewMs ?? 300_000;
  const timestamp = Number(input.timestamp);
  if (!Number.isFinite(timestamp)) return { ok: false, reason: 'invalid' };
  if (Math.abs(now - timestamp) > maxSkewMs) return { ok: false, reason: 'timestamp' };
  if (typeof input.nonce !== 'string' || input.nonce.length < 8) return { ok: false, reason: 'invalid' };
  if (input.nonceCache && !input.nonceCache.check(input.nonce, now)) return { ok: false, reason: 'replay' };
  const data = httpSignatureString({
    method: input.method,
    path: input.path,
    timestamp,
    nonce: input.nonce,
    body: input.body,
  });
  if (!verifyDetached({ publicKeyBase64Url: input.publicKeyBase64Url, data, signatureBase64Url: input.signatureBase64Url })) {
    return { ok: false, reason: 'signature' };
  }
  return { ok: true };
}

/**
 * Parse a `Authorization: DSH1 ...` header.
 * @param {unknown} header
 * @returns {{deviceId: string, timestamp: number, nonce: string, signature: string} | null}
 */
export function parseAuthorizationHeader(header) {
  if (typeof header !== 'string') return null;
  const parts = header.trim().split(/\s+/);
  if (parts.length !== 5 || parts[0] !== 'DSH1') return null;
  const timestamp = Number(parts[2]);
  if (!Number.isFinite(timestamp)) return null;
  return { deviceId: parts[1], timestamp, nonce: parts[3], signature: parts[4] };
}

/**
 * In-memory replay cache for HTTP request nonces (10 minute window).
 * @param {{ttlMs?: number, max?: number, now?: () => number}} [options]
 * @returns {{check: (nonce: string, at?: number) => boolean, size: () => number, clear: () => void}}
 */
export function createNonceCache(options = {}) {
  const ttlMs = options.ttlMs ?? 10 * 60_000;
  const max = options.max ?? 10_000;
  const now = options.now ?? Date.now;
  /** @type {Map<string, number>} */
  const seen = new Map();

  function prune(at) {
    for (const [nonce, storedAt] of seen) {
      if (at - storedAt > ttlMs) seen.delete(nonce);
      else break;
    }
    while (seen.size > max) {
      const oldest = seen.keys().next();
      if (oldest.done) break;
      seen.delete(oldest.value);
    }
  }

  return {
    check(nonce, at = now()) {
      prune(at);
      if (seen.has(nonce)) return false;
      seen.set(nonce, at);
      return true;
    },
    size: () => seen.size,
    clear: () => seen.clear(),
  };
}

/**
 * Human-friendly short code for an SPKI hash: 4 groups of 4 base32-ish chars.
 * @param {string} spkiBase64Url
 * @returns {string}
 */
export function shortFingerprint(spkiBase64Url) {
  const hex = Buffer.from(String(spkiBase64Url), 'base64url').toString('hex').toUpperCase();
  return hex.slice(0, 16).replace(/(.{4})(?=.)/g, '$1-');
}

/**
 * @returns {string} 6-digit pairing code
 */
export function randomPairingCode() {
  const digits = randomBytes(4).readUInt32BE(0) % 1_000_000;
  return String(digits).padStart(6, '0');
}

/**
 * @returns {string} 24-byte base64url nonce
 */
export function randomNonce() {
  return randomBytes(24).toString('base64url');
}
