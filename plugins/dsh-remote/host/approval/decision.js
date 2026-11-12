/**
 * Approval arbitration primitives (docs/09 §5.3):
 *
 * - `createStrategy(mode, deps)` decides whether the phone may claim a request
 *   (phone-first only, at least one online approver, optional tool filter);
 * - `raceDecision()` races the phone answer against the approval timeout and the
 *   Host abort signal (abort -> `cancelled`; timeout -> delegate to desktop);
 * - `createPendingBook()` owns the in-process pending map plus an idempotency
 *   ledger so a second answer yields `409 already_resolved` with who resolved it.
 *
 * Everything here is transport-free and timer-injectable so it can be unit
 * tested without DSH or sockets.
 */

import { randomBytes } from 'node:crypto';

/** Outcomes accepted by the Host approval waterfall. */
export const APPROVAL_OUTCOMES = Object.freeze(['allowed-once', 'rejected', 'cancelled']);

/**
 * @param {'phone-first'|'observe'|'off'} mode
 * @param {{isApproverOnline: () => boolean, tools?: string[], hasAgent?: (req: object) => boolean}} deps
 */
export function createStrategy(mode, deps) {
  const tools = Array.isArray(deps?.tools) ? deps.tools : [];
  return {
    mode,
    /** @param {any} request */
    shouldClaim(request) {
      if (mode !== 'phone-first') return false;
      if (!request || typeof request !== 'object') return false;
      if (typeof deps?.isApproverOnline !== 'function' || !deps.isApproverOnline()) return false;
      if (tools.length > 0 && !tools.includes(request.toolName)) return false;
      if (deps?.hasAgent && !deps.hasAgent(request)) return false;
      return true;
    },
  };
}

/**
 * Race the phone answer against timeout and abort.
 *
 * Resolves exactly once with:
 * - `{kind:'answer', decision:'allow'|'deny'}` — phone decided first;
 * - `{kind:'timeout'}` — nobody answered in time; delegate to the desktop UI;
 * - `{kind:'abort'}` — the Host cancelled the request; return `cancelled`;
 * - `{kind:'error'}` — the answer channel failed; delegate to the desktop UI.
 *
 * @param {object} input
 * @param {Promise<'allow'|'deny'>} input.answer
 * @param {AbortSignal|undefined} input.signal
 * @param {number} input.timeoutMs
 * @param {(fn: () => void, ms: number) => any} [input.setTimer]
 * @param {(timer: any) => void} [input.clearTimer]
 * @returns {Promise<{kind: 'answer', decision: 'allow'|'deny'} | {kind: 'timeout'} | {kind: 'abort'} | {kind: 'error'}>}
 */
export function raceDecision(input) {
  const setTimer = input.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = input.clearTimer ?? ((timer) => clearTimeout(timer));
  return new Promise((resolve) => {
    let settled = false;
    /** @type {any} */
    let timer = null;
    /** @param {{kind: string, decision?: 'allow'|'deny'}} result */
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimer(timer);
      if (input.signal && typeof input.signal.removeEventListener === 'function') {
        input.signal.removeEventListener('abort', onAbort);
      }
      resolve(result);
    };
    const onAbort = () => finish({ kind: 'abort' });
    if (input.signal?.aborted) {
      finish({ kind: 'abort' });
      return;
    }
    if (input.signal && typeof input.signal.addEventListener === 'function') {
      input.signal.addEventListener('abort', onAbort, { once: true });
    }
    timer = setTimer(() => finish({ kind: 'timeout' }), input.timeoutMs);
    Promise.resolve(input.answer).then(
      (decision) => finish({ kind: 'answer', decision: decision === 'allow' ? 'allow' : 'deny' }),
      () => finish({ kind: 'error' }),
    );
  });
}

/**
 * In-process pending approvals + idempotency ledger.
 * @param {{now?: () => number, resolvedTtlMs?: number}} [options]
 */
export function createPendingBook(options = {}) {
  const now = options.now ?? Date.now;
  const resolvedTtlMs = options.resolvedTtlMs ?? 5 * 60_000;
  /** @type {Map<string, any>} */
  const pending = new Map();
  /** @type {Map<string, string>} */
  const idIndex = new Map();
  /** @type {Map<string, {decision: string, by: string, at: number}>} */
  const resolved = new Map();

  /** @param {string} sessionId @param {string} callId */
  function keyOf(sessionId, callId) {
    return `${sessionId}\u0000${callId}`;
  }

  /**
   * @param {any} record
   * @returns {any}
   */
  function add(record) {
    const stored = { ...record, id: record.id ?? `ap_${randomBytes(9).toString('base64url')}` };
    pending.set(keyOf(stored.sessionId, stored.callId), stored);
    idIndex.set(stored.id, keyOf(stored.sessionId, stored.callId));
    return stored;
  }

  /**
   * @param {{id?: string, sessionId?: string, callId?: string}} query
   * @returns {any|null}
   */
  function find(query) {
    if (query.id && idIndex.has(query.id)) {
      return pending.get(idIndex.get(query.id)) ?? null;
    }
    if (query.sessionId && query.callId) {
      return pending.get(keyOf(query.sessionId, query.callId)) ?? null;
    }
    if (query.callId) {
      for (const record of pending.values()) if (record.callId === query.callId) return record;
    }
    return null;
  }

  /** @param {{sessionId: string, callId: string}} query */
  function isPending(query) {
    return pending.has(keyOf(query.sessionId, query.callId));
  }

  /** @param {any} record */
  function remove(record) {
    pending.delete(keyOf(record.sessionId, record.callId));
    idIndex.delete(record.id);
  }

  /**
   * @param {any} record
   * @param {{decision: string, by: string}} resolution
   * @returns {boolean} true when this call recorded the first resolution
   */
  function markResolved(record, resolution) {
    const key = keyOf(record.sessionId, record.callId);
    if (resolved.has(key)) return false;
    resolved.set(key, { decision: resolution.decision, by: resolution.by, at: now(), id: record.id });
    pruneResolved();
    return true;
  }

  function pruneResolved() {
    const cutoff = now() - resolvedTtlMs;
    for (const [key, entry] of resolved) {
      if (entry.at < cutoff) resolved.delete(key);
    }
  }

  /**
   * @param {{id?: string, sessionId?: string, callId?: string}} query
   * @returns {{decision: string, by: string, at: number}|null}
   */
  function lookupResolved(query) {
    if (query.sessionId && query.callId) {
      const entry = resolved.get(keyOf(query.sessionId, query.callId));
      if (entry) return entry;
    }
    if (query.id) {
      for (const entry of resolved.values()) {
        if (entry.id === query.id) return entry;
      }
    }
    return null;
  }

  /**
   * Answer one pending approval.
   * @param {{id?: string, sessionId?: string, callId?: string, decision: 'allow'|'deny', deviceId?: string, note?: string}} input
   * @returns {any} the answered record, or a conflict/not-found marker
   */
  function answer(input) {
    const record = find(input);
    if (!record) {
      const previous = lookupResolved(input);
      if (previous) {
        return {
          ok: false,
          error: 'CONFLICT',
          details: { reason: 'already_resolved', by: previous.by, decision: previous.decision },
        };
      }
      return { ok: false, error: 'NOT_FOUND', details: { reason: 'expired' } };
    }
    const key = keyOf(record.sessionId, record.callId);
    if (resolved.has(key)) {
      const previous = /** @type {{by: string, decision: string}} */ (resolved.get(key));
      return {
        ok: false,
        error: 'CONFLICT',
        details: { reason: 'already_resolved', by: previous.by, decision: previous.decision },
      };
    }
    markResolved(record, { decision: input.decision, by: 'phone' });
    remove(record);
    if (typeof record.settle === 'function') record.settle(input.decision);
    return { ok: true, record };
  }

  /**
   * @param {{sessionId?: string}} [query]
   * @returns {any[]}
   */
  function list(query = {}) {
    const records = [...pending.values()];
    if (query.sessionId) return records.filter((record) => record.sessionId === query.sessionId);
    return records;
  }

  return {
    add,
    find,
    isPending,
    remove,
    markResolved,
    lookupResolved,
    answer,
    list,
    size: () => pending.size,
  };
}
