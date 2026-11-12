/**
 * Auth facade for the gateway: pairing, device keys, WS challenges, role
 * authorization helper, HTTP request signatures, and revocation.
 *
 * Ownership of transport details stays in the gateway; this module only owns
 * identity and pairing state.
 */

import { createPublicKey } from 'node:crypto';
import { randomNonce, signDetached, spkiSha256Base64Url, verifyDetached, verifyHttpSignature } from './signature.js';
import { DEFAULT_ROLE, actionsOf, can } from './roles.js';
import { createPairingService } from './pairing.js';

/**
 * @param {object} options
 * @param {ReturnType<typeof import('../adapters/json-device-store.js').createDeviceRegistry>} options.registry
 * @param {{pairTtlMs: number, pairConfirm: 'manual'|'auto', maxDevices: number}} options.config
 * @param {{info: Function, warn: Function, error: Function}} options.log
 * @param {() => number} [options.now]
 */
export function createAuth(options) {
  const { registry, config, log } = options;
  const now = options.now ?? Date.now;
  const pairing = createPairingService({ ttlMs: config.pairTtlMs, now });
  /** @type {Map<string, {nonce: string, expiresAt: number}>} */
  const challenges = new Map();

  /**
   * Start (or restart) the pairing window and expose its secret material to the
   * panel and to the local `pairing.json` convenience file.
   * @returns {ReturnType<typeof pairing.snapshot>}
   */
  function openPairing() {
    const snapshot = pairing.open();
    log.info('dsh-remote: pairing window opened (code %s, expires in %ds)', snapshot.code, Math.round(config.pairTtlMs / 1000));
    return snapshot;
  }

  /** @returns {ReturnType<typeof pairing.snapshot>} */
  function pairingSnapshot() {
    return pairing.snapshot();
  }

  /**
   * Validate a POST /v1/pair body.
   * @param {unknown} body
   * @param {{ip?: string|null}} [meta]
   * @returns {Promise<{state: 'approved', deviceId: string, role: string, device: object} | {state: 'pending', pairingId: string, pollAfterMs: number, expiresInMs: number}>}
   */
  async function pair(body, meta = {}) {
    const input = /** @type {any} */ (body ?? {});
    const device = input.device;
    if (!device || typeof device !== 'object' || typeof device.publicKey !== 'string') {
      throw new Error('pair request must include device.publicKey');
    }
    if (!decodeSpki(device.publicKey)) {
      throw new Error('device.publicKey is not a valid base64url SPKI DER key');
    }
    if (pairingSnapshot().open !== true) {
      throw Object.assign(new Error('no pairing window is open'), { pairingReason: 'closed' });
    }
    const verified = pairing.verify({ nonce: input.nonce, code: input.code });
    if (!verified.ok) {
      log.warn('dsh-remote: pair attempt rejected (%s)', verified.reason);
      throw Object.assign(new Error(`pairing rejected (${verified.reason})`), { pairingReason: verified.reason });
    }
    const existing = registry.findByPublicKey(device.publicKey);
    if (existing && !existing.revokedAt) {
      await registry.update(existing.id, { lastSeenAt: now(), lastIp: meta.ip ?? existing.lastIp });
      log.info('dsh-remote: re-paired existing device %s', existing.id);
      return { state: 'approved', deviceId: existing.id, role: existing.role, device: { ...existing, lastSeenAt: now() } };
    }
    if (existing && existing.revokedAt) {
      throw Object.assign(new Error('device key is revoked'), { pairingReason: 'revoked' });
    }
    const record = {
      name: device.name,
      platform: device.platform,
      appVersion: device.appVersion,
      publicKey: device.publicKey,
      role: DEFAULT_ROLE,
      lastIp: meta.ip ?? null,
      lastSeenAt: now(),
    };
    if (config.pairConfirm === 'auto') {
      const added = await registry.add(record);
      log.info('dsh-remote: paired %s (%s) as %s', added.name, added.platform, added.role);
      return { state: 'approved', deviceId: added.id, role: added.role, device: added };
    }
    const held = pairing.hold({
      device: record,
      nonce: String(input.nonce ?? ''),
      code: String(input.code ?? ''),
    });
    return {
      state: 'pending',
      pairingId: held.pairingId,
      pollAfterMs: 1000,
      expiresInMs: Math.max(0, held.expiresAt - now()),
    };
  }

  /**
   * Panel decision for a held pairing request (manual mode).
   * @param {string} pairingId
   * @param {boolean} approved
   * @returns {Promise<object|null>}
   */
  async function confirmPairing(pairingId, approved) {
    const held = pairing.status(pairingId);
    if (!held || held.state === 'unknown' || held.state === 'expired') return null;
    if (held.state !== 'pending') return held;
    if (!approved) {
      pairing.confirm(pairingId, { approved: false });
      return pairing.status(pairingId);
    }
    const added = await registry.add({ ...held.device, pairedAt: now() });
    pairing.confirm(pairingId, { approved: true, deviceId: added.id, role: added.role });
    log.info('dsh-remote: panel approved pairing for %s', added.name);
    return pairing.status(pairingId);
  }

  /** @param {string} pairingId */
  function pairingStatus(pairingId) {
    return /** @type {any} */ (pairing.status(pairingId));
  }

  /**
   * Issue a WS challenge nonce for one connection.
   * @returns {{nonce: string, serverTime: number}}
   */
  function issueChallenge() {
    const nonce = randomNonce();
    challenges.set(nonce, { nonce, expiresAt: now() + 10_000 });
    if (challenges.size > 512) {
      const oldest = challenges.keys().next();
      if (!oldest.done) challenges.delete(oldest.value);
    }
    return { nonce, serverTime: now() };
  }

  /**
   * Verify the `auth` frame of one WS connection.
   * @param {{nonce: unknown, deviceId: unknown, sig: unknown}} frame
   * @returns {{ok: true, device: object} | {ok: false, reason: string}}
   */
  function authenticate(frame) {
    const nonce = frame?.nonce;
    const deviceId = frame?.deviceId;
    const sig = frame?.sig;
    if (typeof nonce !== 'string' || typeof deviceId !== 'string' || typeof sig !== 'string') {
      return { ok: false, reason: 'invalid' };
    }
    const challenge = challenges.get(nonce);
    if (!challenge) return { ok: false, reason: 'nonce' };
    if (now() >= challenge.expiresAt) {
      challenges.delete(nonce);
      return { ok: false, reason: 'expired' };
    }
    challenges.delete(nonce);
    const device = registry.find(deviceId);
    if (!device || device.revokedAt) return { ok: false, reason: 'device' };
    if (!verifyDetached({ publicKeyBase64Url: device.publicKey, data: nonce, signatureBase64Url: sig })) {
      return { ok: false, reason: 'signature' };
    }
    const updated = { ...device, lastSeenAt: now() };
    registry.update(device.id, { lastSeenAt: updated.lastSeenAt }).catch((error) => {
      log.warn('dsh-remote: failed to persist lastSeenAt for %s: %s', device.id, String(error && error.message));
    });
    return { ok: true, device: updated };
  }

  /**
   * Verify a signed HTTP request (`Authorization: DSH1 ...`). Not needed by the
   * MVP WS gate but kept for /v1/upload and future endpoints.
   * @param {{method: string, path: string, authorization: unknown, body?: Buffer|string|null, now?: number, nonceCache?: any}} input
   * @returns {{ok: true, device: object} | {ok: false, reason: string}}
   */
  function authenticateHttp(input) {
    const parts = parseAuth(input.authorization);
    if (!parts) return { ok: false, reason: 'format' };
    const device = registry.find(parts.deviceId);
    if (!device || device.revokedAt) return { ok: false, reason: 'device' };
    const result = verifyHttpSignature({
      publicKeyBase64Url: device.publicKey,
      method: input.method,
      path: input.path,
      timestamp: parts.timestamp,
      nonce: parts.nonce,
      signatureBase64Url: parts.signature,
      body: input.body ?? null,
      now: input.now,
      nonceCache: input.nonceCache,
    });
    if (!result.ok) return { ok: false, reason: result.reason };
    return { ok: true, device };
  }

  /**
   * @param {object} device
   * @returns {string[]}
   */
  function actionsFor(device) {
    return actionsOf(device?.role);
  }

  /**
   * @param {string} id
   * @returns {Promise<{revoked: boolean, device?: object}>}
   */
  async function revoke(id) {
    const device = registry.find(id);
    if (!device) return { revoked: false };
    await registry.revoke(id);
    log.info('dsh-remote: revoked device %s', id);
    return { revoked: true, device: { ...device, revokedAt: now() } };
  }

  function dispose() {
    pairing.close();
    challenges.clear();
  }

  return {
    pairing,
    registry,
    openPairing,
    pairingSnapshot,
    pair,
    confirmPairing,
    pairingStatus,
    pendingPairings: () => pairing.pendingList(),
    issueChallenge,
    authenticate,
    authenticateHttp,
    actionsFor,
    can,
    revoke,
    dispose,
    /** @returns {string} */
    deviceIdOf: (device) => String(device?.id ?? ''),
  };
}

/**
 * @param {unknown} value
 * @returns {Buffer|null}
 */
function decodeSpki(value) {
  if (typeof value !== 'string') return null;
  try {
    const der = Buffer.from(value, 'base64url');
    if (der.length < 60) return null;
    createPublicKey({ key: der, format: 'der', type: 'spki' });
    return der;
  } catch {
    return null;
  }
}

/**
 * @param {unknown} header
 * @returns {{deviceId: string, timestamp: number, nonce: string, signature: string} | null}
 */
function parseAuth(header) {
  if (typeof header !== 'string') return null;
  const parts = header.trim().split(/\s+/);
  if (parts.length !== 5 || parts[0] !== 'DSH1') return null;
  const timestamp = Number(parts[2]);
  if (!Number.isFinite(timestamp)) return null;
  return { deviceId: parts[1], timestamp, nonce: parts[3], signature: parts[4] };
}

export { spkiSha256Base64Url, signDetached };
