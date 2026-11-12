/**
 * Event pump: Host Cordis events -> protocol frames (docs/04 §9).
 *
 * - durable `session/event` -> `item {kind:"entry", ...}` with the DSH `seq`
 *   (`es`) so a reconnecting App can resume by sequence;
 * - `agent/assistant-stream` chunks -> coalesced `item {kind:"delta"}` frames
 *   (50 ms batching, ~512 byte flush threshold), never persisted;
 * - `agent/status` / `api-session/*` -> `evt session.summary` upserts and a
 *   transient `state` delta;
 * - keeps the in-memory summary/projection cache used by the list usecases and
 *   the approval context enricher (last `tool/call` per session).
 */

const COALESCE_MS = 50;
const COALESCE_BYTES = 512;

/**
 * @param {object} options
 * @param {ReturnType<typeof import('../config.js').loadConfig>} options.config
 * @param {ReturnType<typeof import('../gateway/connections.js').createConnections>} options.connections
 * @param {ReturnType<typeof import('./entry-mappers.js').createEntryMappers>} options.mappers
 * @param {ReturnType<typeof import('../adapters/cordis-events.js').createEventSource>} options.events
 * @param {{info: Function, warn: Function}} [options.log]
 * @param {() => number} [options.now]
 */
export function createPump(options) {
  const { connections, mappers, events } = options;
  const log = options.log ?? { info() {}, warn() {} };
  const now = options.now ?? Date.now;

  /** @type {Map<string, object>} */
  const summaries = new Map();
  /** @type {Map<string, {running: boolean, status: string, waiting: string|null}>} */
  const statuses = new Map();
  /** @type {Map<string, Map<string, {name: string, args: string}>>} */
  const toolCalls = new Map();
  /** @type {Map<string, {text: string, reasoning: string, timer: any}>} */
  const buffers = new Map();
  /** @type {Array<() => void>} */
  let disposers = [];
  let started = false;

  function start() {
    if (started) return stop;
    started = true;
    const offs = [
      events.onSessionEvent(handleSessionEvent),
      events.onAssistantStream(handleAssistantStream),
      events.onAgentStatus(handleAgentStatus),
      events.onApiSession('added', (sessionId) => handleApiSessionAdded(sessionId)),
      events.onApiSession('removed', (sessionId) => handleApiSessionRemoved(sessionId)),
      events.onApiSession('status', (sessionId, value) => handleApiSessionStatus(sessionId, value)),
    ];
    disposers = offs;
    log.info('dsh-remote: event pump started');
    return stop;
  }

  function stop() {
    if (!started) return;
    started = false;
    for (const disposer of disposers) {
      try {
        disposer();
      } catch {
        // ignore
      }
    }
    disposers = [];
    for (const buffer of buffers.values()) if (buffer.timer) clearTimeout(buffer.timer);
    buffers.clear();
  }

  // ── durable session events ────────────────────────────────────────────────

  /**
   * @param {object} session
   * @param {object} event
   */
  function handleSessionEvent(session, event) {
    const sessionId = sessionIdOf(session);
    if (!sessionId || !event) return;
    const entry = mappers.map(event);
    if (!entry) return;
    if (entry.type === 'tool.call' && entry.callId) {
      rememberToolCall(sessionId, entry.callId, { name: entry.name, args: entry.args });
    }
    for (const connection of connections.subscribersOf(sessionId)) {
      connection.sendItem(sessionId, entry, entry.es);
    }
    if (entry.type === 'title') {
      patchSummary(sessionId, { title: entry.title });
      broadcastSummary(sessionId);
    } else if (entry.type === 'model') {
      patchSummary(sessionId, {
        model: { provider: entry.provider, model: entry.model, reasoningEffort: entry.reasoningEffort },
      });
      broadcastSummary(sessionId);
    }
  }

  // ── transient assistant stream ────────────────────────────────────────────

  /**
   * @param {{agent?: object, frame?: object}} payload
   */
  function handleAssistantStream(payload) {
    const sessionId = sessionIdOf(payload.agent);
    const frame = /** @type {any} */ (payload.frame);
    if (!sessionId || !frame || frame.type !== 'chunk') return;
    const chunk = frame.chunk;
    if (!chunk || typeof chunk !== 'object') return;
    const subscribers = connections.subscribersOf(sessionId);
    if (subscribers.length === 0) return;
    switch (chunk.type) {
      case 'text-delta':
        for (const connection of subscribers) bufferDelta(connection, sessionId, 'text', String(chunk.text ?? ''));
        break;
      case 'reasoning-delta':
        for (const connection of subscribers) bufferDelta(connection, sessionId, 'reasoning', String(chunk.text ?? ''));
        break;
      case 'tool-call-delta':
        for (const connection of subscribers) {
          connection.sendItem(sessionId, {
            kind: 'delta',
            type: 'tool-args',
            callId: chunk.id,
            text: String(chunk.argumentsDelta ?? ''),
          });
        }
        break;
      case 'usage':
        for (const connection of subscribers) {
          connection.sendItem(sessionId, { kind: 'delta', type: 'usage', usage: chunk.usage ?? chunk });
        }
        break;
      default:
        break;
    }
  }

  /**
   * @param {import('../gateway/connections.js').Connection} connection
   * @param {string} sessionId
   * @param {'text'|'reasoning'} kind
   * @param {string} text
   */
  function bufferDelta(connection, sessionId, kind, text) {
    if (!text) return;
    const key = `${connection.id}:${sessionId}`;
    let buffer = buffers.get(key);
    if (!buffer) {
      buffer = { text: '', reasoning: '', timer: null };
      buffers.set(key, buffer);
    }
    if (kind === 'text') buffer.text += text;
    else buffer.reasoning += text;
    const total = buffer.text.length + buffer.reasoning.length;
    if (total >= COALESCE_BYTES) {
      flushBuffer(connection, sessionId, key);
      return;
    }
    if (!buffer.timer) {
      buffer.timer = setTimeout(() => flushBuffer(connection, sessionId, key), COALESCE_MS);
      buffer.timer.unref?.();
    }
  }

  /**
   * @param {import('../gateway/connections.js').Connection} connection
   * @param {string} sessionId
   * @param {string} key
   */
  function flushBuffer(connection, sessionId, key) {
    const buffer = buffers.get(key);
    if (!buffer) return;
    buffers.delete(key);
    if (buffer.timer) clearTimeout(buffer.timer);
    if (buffer.text) connection.sendItem(sessionId, { kind: 'delta', type: 'text', text: buffer.text });
    if (buffer.reasoning) {
      connection.sendItem(sessionId, { kind: 'delta', type: 'reasoning', text: buffer.reasoning });
    }
  }

  // ── status / list events ──────────────────────────────────────────────────

  /**
   * @param {{agent?: object, status?: string}} payload
   */
  function handleAgentStatus(payload) {
    const sessionId = sessionIdOf(payload.agent);
    if (!sessionId) return;
    const running = payload.status === 'running';
    setStatus(sessionId, running ? 'running' : 'idle', running ? null : null);
    for (const connection of connections.subscribersOf(sessionId)) {
      connection.sendItem(sessionId, { kind: 'delta', type: 'state', running });
    }
    broadcastSummary(sessionId);
  }

  /** @param {string|undefined} sessionId */
  function handleApiSessionAdded(sessionId) {
    if (!sessionId) return;
    if (!summaries.has(sessionId)) {
      const status = statuses.get(sessionId)?.status ?? 'idle';
      summaries.set(sessionId, {
        id: sessionId,
        title: null,
        workspaceId: null,
        cwd: null,
        running: status === 'running',
        status,
        agentAvailable: false,
        blank: false,
        parentSessionId: null,
        origin: null,
        preset: null,
        model: null,
        updatedAt: now(),
        lastPromptAt: null,
        pendingApprovals: 0,
        pendingQuestions: 0,
        unreadHint: false,
      });
    }
    broadcastSummary(sessionId);
  }

  /** @param {string|undefined} sessionId */
  function handleApiSessionRemoved(sessionId) {
    if (!sessionId) return;
    const summary = summaries.get(sessionId) ?? { id: sessionId };
    summaries.delete(sessionId);
    statuses.delete(sessionId);
    toolCalls.delete(sessionId);
    connections.broadcastEvent('session.summary', { op: 'remove', session: summary });
  }

  /**
   * @param {string|undefined} sessionId
   * @param {unknown} value
   */
  function handleApiSessionStatus(sessionId, value) {
    if (!sessionId) return;
    const running = typeof value === 'boolean' ? value : true;
    setStatus(sessionId, running ? 'running' : 'idle');
    broadcastSummary(sessionId);
  }

  // ── cache / queries ───────────────────────────────────────────────────────

  /**
   * @param {string} sessionId
   * @param {string} status
   * @param {string|null} [waiting]
   */
  function setStatus(sessionId, status, waiting = null) {
    const current = statuses.get(sessionId) ?? { running: false, status: 'idle', waiting: null };
    current.status = status;
    current.running = status === 'running';
    current.waiting = waiting;
    statuses.set(sessionId, current);
    patchSummary(sessionId, { status, running: current.running, updatedAt: now() });
  }

  /**
   * @param {string} sessionId
   * @param {object} patch
   */
  function patchSummary(sessionId, patch) {
    const existing = summaries.get(sessionId);
    if (!existing) {
      summaries.set(sessionId, {
        id: sessionId,
        title: null,
        workspaceId: null,
        cwd: null,
        running: false,
        status: 'idle',
        agentAvailable: false,
        blank: false,
        parentSessionId: null,
        origin: null,
        preset: null,
        model: null,
        updatedAt: now(),
        lastPromptAt: null,
        pendingApprovals: 0,
        pendingQuestions: 0,
        unreadHint: false,
        ...patch,
      });
      return;
    }
    Object.assign(existing, patch);
  }

  /** @param {string} sessionId */
  function broadcastSummary(sessionId) {
    const summary = summaries.get(sessionId);
    if (!summary) return;
    connections.broadcastEvent('session.summary', { op: 'upsert', session: summary });
  }

  /**
   * @param {object} summary protocol summary (from a usecase list/get)
   * @returns {object}
   */
  function upsertSummary(summary) {
    if (!summary || typeof summary.id !== 'string') return summary;
    const live = statuses.get(summary.id);
    const merged = { ...summary };
    if (live) {
      merged.status = live.status;
      merged.running = live.running;
    }
    const previous = summaries.get(summary.id);
    summaries.set(summary.id, previous ? { ...previous, ...merged } : merged);
    return merged;
  }

  /** @param {string} sessionId */
  function summaryOf(sessionId) {
    return summaries.get(sessionId) ?? null;
  }

  /** @param {string} sessionId */
  function statusOf(sessionId) {
    return statuses.get(sessionId)?.status ?? null;
  }

  /**
   * @param {string} sessionId
   * @param {string} status
   */
  function overrideStatus(sessionId, status) {
    const current = statuses.get(sessionId) ?? { running: false, status: 'idle', waiting: null };
    current.status = status;
    current.running = status === 'running';
    statuses.set(sessionId, current);
  }

  /**
   * @param {string} sessionId
   * @param {string} callId
   * @param {{name: string, args: string}} value
   */
  function rememberToolCall(sessionId, callId, value) {
    let map = toolCalls.get(sessionId);
    if (!map) {
      map = new Map();
      toolCalls.set(sessionId, map);
    }
    map.set(callId, value);
    if (map.size > 64) {
      const oldest = map.keys().next();
      if (!oldest.done) map.delete(oldest.value);
    }
  }

  /**
   * @param {string} sessionId
   * @param {string} callId
   * @returns {{name: string, args: string}|null}
   */
  function findToolCall(sessionId, callId) {
    return toolCalls.get(sessionId)?.get(callId) ?? null;
  }

  /** @returns {Map<string, object>} */
  function allSummaries() {
    return summaries;
  }

  return {
    start,
    stop,
    upsertSummary,
    summaryOf,
    statusOf,
    overrideStatus,
    setStatus,
    findToolCall,
    allSummaries,
    broadcast: (ev, data) => connections.broadcastEvent(ev, data),
  };
}

/**
 * @param {unknown} subject
 * @returns {string|undefined}
 */
function sessionIdOf(subject) {
  if (!subject || typeof subject !== 'object') return undefined;
  const value = /** @type {any} */ (subject);
  if (typeof value.id === 'string') return value.id;
  if (typeof value.sessionId === 'string') return value.sessionId;
  if (value.session && typeof value.session.id === 'string') return value.session.id;
  return undefined;
}
