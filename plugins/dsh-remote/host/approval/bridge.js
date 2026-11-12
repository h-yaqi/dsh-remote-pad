/**
 * Approval bridge: prepended `approval/request` answerer with phone-first
 * arbitration (docs/04 §10, docs/02 §3.3).
 *
 * Invariants:
 * 1. Claim or delegate before deciding: once we return an outcome the desktop UI
 *    never sees the request; a timeout or an offline phone MUST delegate through
 *    `next()` (never return a local "deny" for a timeout).
 * 2. Never throw (a throw is normalized to `unavailable`, i.e. fail-closed deny).
 * 3. Honour `req.signal`: abort -> `cancelled`, never `allowed-once`.
 * 4. Only phone answers map to `allowed-once` / `rejected`.
 */

import { randomBytes } from 'node:crypto';
import { rpcError } from '../errors.js';
import { createStrategy, createPendingBook, raceDecision } from './decision.js';
import { enrichApprovalContext } from './context-enrich.js';

/**
 * @param {object} options
 * @param {ReturnType<typeof import('../config.js').loadConfig>} options.config
 * @param {ReturnType<typeof import('../gateway/connections.js').createConnections>} options.connections
 * @param {ReturnType<typeof import('../events/pump.js').createPump>} options.pump
 * @param {ReturnType<typeof import('../adapters/approval-waterfall.js').createApprovalSeam>} options.seam
 * @param {{info: Function, warn: Function}} [options.log]
 * @param {() => number} [options.now]
 * @param {any} [options.book]
 * @param {any} [options.strategy]
 */
export function createApprovalBridge(options) {
  const { config, connections, pump, seam } = options;
  const log = options.log ?? { info() {}, warn() {} };
  const now = options.now ?? Date.now;
  const book = options.book ?? createPendingBook({ now });
  /** @type {ReturnType<typeof createStrategy>} */
  let strategy =
    options.strategy ??
    createStrategy(config.approvalMode, {
      isApproverOnline: () => connections.onlineApproverCount() > 0,
      tools: config.approvalTools,
    });

  /**
   * Switch the active approval mode at runtime (panel select). The change is not
   * persisted to the Cordis config document in the MVP (see GAPS.md).
   * @param {'phone-first'|'observe'|'off'} mode
   */
  function setMode(mode) {
    if (!['phone-first', 'observe', 'off'].includes(mode)) throw new Error(`unknown approval mode ${mode}`);
    config.approvalMode = mode;
    strategy = createStrategy(mode, {
      isApproverOnline: () => connections.onlineApproverCount() > 0,
      tools: config.approvalTools,
    });
  }

  function start() {
    if (config.approvalMode === 'off') {
      log.info('dsh-remote: approval bridge disabled (approvalMode=off)');
      return () => {};
    }
    return seam.start(handleApproval);
  }

  /**
   * @param {any} request ApprovalRequestEvent
   * @param {() => Promise<string>} next
   * @returns {Promise<string|undefined>}
   */
  async function handleApproval(request, next) {
    /** @type {any} */
    let record = null;
    try {
      if (config.approvalMode === 'off') return next();
      const sessionId = request?.agent?.session?.id ?? request?.agent?.id;
      const callId = request?.callId;
      if (!sessionId || !callId) {
        log.warn('dsh-remote: approval request without session/call id; delegating');
        return next();
      }
      if (config.approvalMode === 'observe') {
        // Mirror-only: notify the phone but let the desktop UI answer.
        const observeView = buildView({
          id: `ap_${randomBytes(9).toString('base64url')}`,
          sessionId,
          callId,
          toolName: request.toolName,
          reason: request.reason,
          displayReason: request.displayReason,
          expiresAt: now() + config.approvalTimeoutMs,
          mode: 'observe',
        });
        pump.broadcast('approval.request', observeView);
        return next();
      }
      if (!strategy.shouldClaim(request)) return next();
      if (book.isPending({ sessionId, callId })) return next();
      /** @type {(value: 'allow'|'deny') => void} */
      let settle = () => {};
      const answer = new Promise((resolve) => {
        settle = resolve;
      });
      record = book.add({
        id: `ap_${randomBytes(9).toString('base64url')}`,
        sessionId,
        callId,
        toolName: request.toolName,
        reason: request.reason ?? null,
        displayReason: request.displayReason ?? null,
        expiresAt: now() + config.approvalTimeoutMs,
        createdAt: now(),
        settle,
      });
      pump.overrideStatus(sessionId, 'waiting_approval');
      pump.broadcast('approval.request', buildView(record));
      log.info('dsh-remote: approval claimed for phone (%s / %s)', record.toolName, record.id);

      const outcome = await raceDecision({
        answer,
        signal: request.signal,
        timeoutMs: config.approvalTimeoutMs,
      });

      book.remove(record);
      pump.overrideStatus(sessionId, 'running');
      if (outcome.kind === 'answer') {
        const decision = outcome.decision === 'allow' ? 'allow' : 'deny';
        if (config.requireDesktopConfirm && decision === 'allow') {
          // High-risk mode: require a desktop confirmation before granting. The
          // MVP has no panel confirmation channel yet, so delegate to the desktop
          // UI (safe default) instead of granting from the phone alone.
          book.markResolved(record, { decision, by: 'phone' });
          pump.broadcast('approval.resolved', { id: record.id, decision, by: 'phone' });
          log.warn('dsh-remote: requireDesktopConfirm set; delegating phone allow to desktop');
          return next();
        }
        book.markResolved(record, { decision, by: 'phone' });
        pump.broadcast('approval.resolved', { id: record.id, decision, by: 'phone' });
        return decision === 'allow' ? 'allowed-once' : 'rejected';
      }
      if (outcome.kind === 'abort') {
        book.markResolved(record, { decision: 'cancelled', by: 'system' });
        pump.broadcast('approval.resolved', { id: record.id, decision: 'cancelled', by: 'system' });
        return 'cancelled';
      }
      // timeout / phone channel error -> desktop takes over
      book.markResolved(record, { decision: 'timeout', by: 'system' });
      pump.broadcast('approval.resolved', { id: record.id, decision: 'timeout', by: 'system' });
      return next();
    } catch (error) {
      if (record) {
        try {
          book.remove(record);
          book.markResolved(record, { decision: 'cancelled', by: 'system' });
        } catch {
          // ignore
        }
      }
      log.warn('dsh-remote: approval bridge error; delegating (%s)', String(error && error.message));
      try {
        return await next();
      } catch {
        return 'unavailable';
      }
    }
  }

  /**
   * Build the wire `approval.request` payload.
   * @param {any} record
   * @returns {object}
   */
  function buildView(record) {
    const toolCall = pump.findToolCall(record.sessionId, record.callId);
    const summary = pump.summaryOf(record.sessionId);
    return {
      id: record.id,
      sessionId: record.sessionId,
      callId: record.callId,
      toolName: record.toolName,
      reason: record.reason ?? undefined,
      displayReason: record.displayReason ?? undefined,
      context: enrichApprovalContext({ toolName: record.toolName, toolCall, summary }),
      expiresInMs: Math.max(0, record.expiresAt - now()),
      mode: record.mode ?? 'phone-first',
    };
  }

  /**
   * Answer a pending approval from a phone.
   * @param {{id?: string, sessionId?: string, callId?: string, decision: 'allow'|'deny', note?: string, deviceId: string}} input
   * @returns {{accepted: true}}
   */
  function answer(input) {
    if (config.approvalMode === 'off') {
      throw rpcError('FORBIDDEN', 'approvals are disabled', {
        details: { requiredAction: 'approval.answer', reason: 'approval_mode_off' },
      });
    }
    const result = book.answer(input);
    if (!result.ok) {
      if (result.error === 'CONFLICT') {
        throw rpcError('CONFLICT', 'approval already resolved', { details: result.details });
      }
      throw rpcError('NOT_FOUND', 'approval is not pending', { details: result.details });
    }
    log.info('dsh-remote: approval %s answered by %s (%s)', result.record.id, input.deviceId, input.decision);
    return { accepted: true };
  }

  /**
   * @param {{sessionId?: string}} [query]
   * @returns {{items: object[], asOf: number}}
   */
  function pending(query = {}) {
    return {
      items: book.list({ sessionId: query.sessionId }).map((record) => buildView(record)),
      asOf: now(),
    };
  }

  return {
    start,
    answer,
    pending,
    setMode,
    book,
    get strategy() {
      return strategy;
    },
    /** current in-process pending count (diagnostics) */
    pendingCount: () => book.size(),
  };
}
