/**
 * `session.open` stream usecase (docs/03 §6.1).
 *
 * Opens `session/follow` with `assistantStream: true`, sends the protocol
 * `snapshot` (session summary, cursor, entries, assistant stream baseline,
 * pending approvals), then streams `item` frames until the follow ends, the App
 * cancels, or the connection closes.
 *
 * `sinceSeq` resume: the follow snapshot already contains the newest window; we
 * filter entries above the App cursor. If the cursor predates the snapshot
 * window the gap cannot be replayed cheaply here, so the stream fails with
 * `RESYNC_REQUIRED` and the App re-opens with `sinceSeq: null` (docs/03 §6.1).
 */

import { rpcError, toWireError } from '../errors.js';
import { minimalSummary, toProtocolSummary } from '../events/summaries.js';

const SNAPSHOT_TIMEOUT_MS = 10_000;
const MAX_LIMIT = 200;

/**
 * @param {import('../gateway/methods.js').MethodRegistry} methods
 * @param {object} deps
 * @param {ReturnType<typeof import('../adapters/session-api.js').createSessionApi>} deps.sessionApi
 * @param {ReturnType<typeof import('../events/entry-mappers.js').createEntryMappers>} deps.mappers
 * @param {ReturnType<typeof import('../events/pump.js').createPump>} deps.pump
 * @param {ReturnType<typeof import('../approval/bridge.js').createApprovalBridge>} [deps.bridge]
 */
export function registerSessionOpenMethod(methods, deps) {
  const { sessionApi, mappers, pump, bridge } = deps;

  methods.register('session.open', {
    action: 'session.read',
    open: async (params, context) => {
      if (!params || typeof params.sessionId !== 'string' || !params.sessionId) {
        throw rpcError('INVALID_ARGUMENT', 'sessionId is required');
      }
      const sessionId = params.sessionId;
      const sinceSeq =
        params.sinceSeq === undefined || params.sinceSeq === null ? null : Number(params.sinceSeq);
      if (sinceSeq !== null && (!Number.isInteger(sinceSeq) || sinceSeq < 0)) {
        throw rpcError('INVALID_ARGUMENT', 'sinceSeq must be a non-negative integer or null');
      }
      const maxMessages = clamp(params.maxMessages ?? 50, 1, MAX_LIMIT);

      const controller = new AbortController();
      const abort = () => controller.abort(new Error('stream cancelled'));
      if (context.signal.aborted) abort();
      else context.signal.addEventListener('abort', abort, { once: true });

      const stream = sessionApi.follow({ sessionId, maxMessages, assistantStream: true }, controller.signal);
      const iterator = stream[Symbol.asyncIterator]();

      let first;
      try {
        first = await nextWithTimeout(iterator, SNAPSHOT_TIMEOUT_MS, controller);
      } catch (error) {
        throw rpcError('TIMEOUT', `no session snapshot within ${SNAPSHOT_TIMEOUT_MS}ms`, {
          details: { reason: 'snapshot_timeout' },
        });
      }
      if (!first || first.done || !first.value) {
        throw rpcError('UNAVAILABLE', `session ${sessionId} is not readable`);
      }
      const snapshotFrame = /** @type {any} */ (first.value);
      if (snapshotFrame.type !== 'snapshot') {
        throw rpcError('INTERNAL', 'session/follow did not open with a snapshot');
      }

      const allEntries = [];
      for (const record of snapshotFrame.records ?? []) {
        const entry = mappers.map(record?.event ?? record);
        if (entry) allEntries.push(entry);
      }
      let entries = allEntries;
      if (sinceSeq !== null) {
        const oldest = allEntries.find((entry) => typeof entry.es === 'number');
        if (oldest && typeof oldest.es === 'number' && oldest.es > sinceSeq + 1) {
          throw rpcError('RESYNC_REQUIRED', 'event gap is older than the replay window', {
            details: { fromSeq: sinceSeq, oldestSeq: oldest.es },
          });
        }
        entries = allEntries.filter((entry) => typeof entry.es !== 'number' || entry.es > sinceSeq);
      }

      const summary = await sessionSummary(sessionId, snapshotFrame.header);
      const snapshot = {
        session: summary,
        cursor: snapshotFrame.cursor ?? null,
        entries,
        hasMore: snapshotFrame.hasMore === true,
        assistantStream: mapAssistantStreamBaseline(snapshotFrame.assistantStream),
        pending: {
          approvals: bridge ? bridge.pending({ sessionId }).items : [],
          questions: [],
        },
      };

      let closed = false;
      const dispose = () => {
        if (closed) return;
        closed = true;
        controller.abort(new Error('stream disposed'));
        try {
          const returned = iterator.return?.();
          if (returned && typeof returned.catch === 'function') returned.catch(() => {});
        } catch {
          // ignore
        }
      };

      if (!context.subscribe(dispose)) {
        dispose();
        throw rpcError('RATE_LIMITED', 'too many concurrent streams on this device');
      }
      context.send({ v: 1, t: 'snapshot', sid: context.sid, d: snapshot });

      void (async () => {
        try {
          for (;;) {
            const next = await iterator.next();
            if (next.done) {
              context.connection.sendEnd(context.sid, 'completed');
              context.connection.unsubscribe(context.sid);
              break;
            }
            const frame = /** @type {any} */ (next.value);
            if (!frame) continue;
            if (frame.type === 'event') {
              const entry = mappers.map(frame.event ?? frame);
              if (entry) context.connection.sendItem(context.sid, entry, entry.es);
            } else if (frame.type === 'assistant-stream') {
              emitAssistantStreamDelta(context.connection, context.sid, frame.frame);
            }
          }
        } catch (error) {
          if (!controller.signal.aborted && !context.connection.closed) {
            context.connection.sendStreamError(context.sid, toWireError(error));
            context.connection.unsubscribe(context.sid);
          }
        }
      })();

      return { dispose };
    },
  });

  /**
   * @param {string} sessionId
   * @param {any} header
   * @returns {Promise<object>}
   */
  async function sessionSummary(sessionId, header) {
    const cached = pump.summaryOf(sessionId);
    if (cached) return cached;
    try {
      const items = await sessionApi.list();
      for (const item of items) {
        if (item?.sessionId !== sessionId) continue;
        return pump.upsertSummary(toProtocolSummary(item, { status: pump.statusOf(sessionId) ?? undefined }));
      }
    } catch {
      // Fall through to the minimal summary.
    }
    return pump.upsertSummary(
      minimalSummary({ sessionId, cwd: header?.cwd, updatedAt: header?.createdAt ?? Date.now() }),
    );
  }
}

/**
 * @param {AsyncIterator<unknown>} iterator
 * @param {number} timeoutMs
 * @param {AbortController} controller
 * @returns {Promise<IteratorResult<unknown>>}
 */
function nextWithTimeout(iterator, timeoutMs, controller) {
  return new Promise((resolve, reject) => {
    /** @type {any} */
    let timer = setTimeout(() => {
      controller.abort(new Error('snapshot timeout'));
      reject(new Error('snapshot timeout'));
    }, timeoutMs);
    timer.unref?.();
    Promise.resolve(iterator.next()).then(
      (result) => {
        clearTimeout(timer);
        resolve(result);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * @param {any} baseline
 * @returns {object|null}
 */
function mapAssistantStreamBaseline(baseline) {
  if (!baseline || typeof baseline !== 'object') return null;
  const attempt = baseline.activeAttempt;
  if (!attempt) return null;
  return {
    attemptId: attempt.attemptId,
    stream: Array.isArray(attempt.stream) ? attempt.stream : [],
  };
}

/**
 * @param {import('../gateway/connections.js').Connection} connection
 * @param {string} sid
 * @param {any} frame
 */
function emitAssistantStreamDelta(connection, sid, frame) {
  if (!frame || frame.type !== 'chunk' || !frame.chunk) return;
  const chunk = frame.chunk;
  switch (chunk.type) {
    case 'text-delta':
      connection.sendItem(sid, { kind: 'delta', type: 'text', text: String(chunk.text ?? '') });
      break;
    case 'reasoning-delta':
      connection.sendItem(sid, { kind: 'delta', type: 'reasoning', text: String(chunk.text ?? '') });
      break;
    case 'tool-call-delta':
      connection.sendItem(sid, {
        kind: 'delta',
        type: 'tool-args',
        callId: chunk.id,
        text: String(chunk.argumentsDelta ?? ''),
      });
      break;
    case 'usage':
      connection.sendItem(sid, { kind: 'delta', type: 'usage', usage: chunk.usage ?? chunk });
      break;
    default:
      break;
  }
}

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.min(max, Math.max(min, Math.floor(number)));
}
