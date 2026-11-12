/**
 * Pairing-window state machine (docs/03 §3.1, docs/04 §7.1).
 *
 * One window is open at a time: a 24-byte `nonce` (the real secret), a 6-digit
 * `code` for human cross-checking, a TTL (default 120s), and an attempt counter
 * that invalidates the window after 5 mismatches.
 *
 * `pairConfirm=manual` parks a verified device request in `pending` until the
 * desktop panel confirms it; `pairConfirm=auto` lets the gateway register the
 * device immediately.
 */

import { randomBytes } from 'node:crypto';
import { randomNonce, randomPairingCode } from './signature.js';

/**
 * @typedef {object} PairingWindow
 * @property {string} nonce
 * @property {string} code
 * @property {number} expiresAt
 * @property {number} attempts
 */

/**
 * @typedef {object} PendingPairing
 * @property {string} pairingId
 * @property {string} state  'pending'|'approved'|'denied'|'expired'
 * @property {number} expiresAt
 * @property {object} device
 * @property {string} nonce
 * @property {string} code
 * @property {string} [deviceId]
 * @property {string} [role]
 */

/**
 * @param {{ttlMs?: number, now?: () => number, maxAttempts?: number, randomBytes?: typeof randomBytes}} [options]
 */
export function createPairingService(options = {}) {
  const ttlMs = options.ttlMs ?? 120_000;
  const now = options.now ?? Date.now;
  const maxAttempts = options.maxAttempts ?? 5;

  /** @type {PairingWindow|null} */
  let window = null;
  /** @type {Map<string, PendingPairing>} */
  const pending = new Map();

  function open() {
    window = {
      nonce: randomNonce(),
      code: randomPairingCode(),
      expiresAt: now() + ttlMs,
      attempts: 0,
    };
    pending.clear();
    return snapshot();
  }

  /** @returns {Promise<PairingWindow|null>} */
  function activeWindow() {
    if (window && now() >= window.expiresAt) {
      window = null;
    }
    return window;
  }

  /**
   * @returns {{open: boolean, nonce?: string, code?: string, expiresAt?: number, remainingMs?: number}}
   */
  function snapshot() {
    const active = activeWindow();
    if (!active) return { open: false };
    return {
      open: true,
      nonce: active.nonce,
      code: active.code,
      expiresAt: active.expiresAt,
      remainingMs: Math.max(0, active.expiresAt - now()),
    };
  }

  /**
   * Verify a pair request against the active window.
   * @param {{nonce?: unknown, code?: unknown}} input
   * @returns {{ok: true, window: PairingWindow} | {ok: false, reason: 'closed'|'expired'|'mismatch'|'attempts'}}
   */
  function verify(input) {
    const active = window;
    if (!active) return { ok: false, reason: 'closed' };
    if (now() >= active.expiresAt) {
      window = null;
      return { ok: false, reason: 'expired' };
    }
    const nonce = typeof input?.nonce === 'string' ? input.nonce : '';
    const code = typeof input?.code === 'string' ? input.code : '';
    const matches = nonce.length > 0 && nonce === active.nonce && code === active.code;
    if (matches) {
      active.attempts = 0;
      return { ok: true, window: active };
    }
    active.attempts += 1;
    if (active.attempts >= maxAttempts) {
      window = null;
      return { ok: false, reason: 'attempts' };
    }
    return { ok: false, reason: 'mismatch' };
  }

  /**
   * Park a verified device request until the panel decides (manual mode).
   * @param {{device: object, nonce: string, code: string}} input
   * @returns {PendingPairing}
   */
  function hold(input) {
    const pairingId = `p_${randomBytes(12).toString('base64url')}`;
    /** @type {PendingPairing} */
    const entry = {
      pairingId,
      state: 'pending',
      expiresAt: window?.expiresAt ?? now() + ttlMs,
      device: input.device,
      nonce: input.nonce,
      code: input.code,
    };
    pending.set(pairingId, entry);
    return entry;
  }

  /**
   * Panel decision for one held request.
   * @param {string} pairingId
   * @param {{approved: boolean, deviceId?: string, role?: string}} decision
   * @returns {PendingPairing|null}
   */
  function confirm(pairingId, decision) {
    const entry = pending.get(pairingId);
    if (!entry) return null;
    entry.state = decision.approved ? 'approved' : 'denied';
    if (decision.approved) {
      entry.deviceId = decision.deviceId;
      entry.role = decision.role;
    }
    return entry;
  }

  /**
   * @param {string} pairingId
   * @returns {PendingPairing|{state: 'unknown'}}
   */
  function status(pairingId) {
    if (typeof pairingId !== 'string' || !pairingId) return { state: 'unknown' };
    const entry = pending.get(pairingId);
    if (!entry) return { state: 'unknown' };
    if (entry.state === 'pending' && now() >= entry.expiresAt) {
      entry.state = 'expired';
    }
    return entry;
  }

  /** @returns {PendingPairing[]} */
  function pendingList() {
    return [...pending.values()].map((entry) => {
      if (entry.state === 'pending' && now() >= entry.expiresAt) entry.state = 'expired';
      return entry;
    });
  }

  function close() {
    window = null;
    pending.clear();
  }

  return { open, snapshot, verify, hold, confirm, status, pendingList, close, maxAttempts };
}
