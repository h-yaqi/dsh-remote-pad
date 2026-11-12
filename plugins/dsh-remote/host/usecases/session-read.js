/**
 * Read usecases: `session.list`, `session.get`, `session.page` (docs/03 §5.2).
 *
 * `session/list` only exposes a header list; filtering, sorting, and pagination
 * happen here in memory. Live running/waiting state comes from the event pump so
 * list rows and `session.summary` events never disagree.
 */

import { rpcError } from '../errors.js';
import { toProtocolSummary } from '../events/summaries.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/**
 * @param {import('../gateway/methods.js').MethodRegistry} methods
 * @param {object} deps
 * @param {ReturnType<typeof import('../adapters/session-api.js').createSessionApi>} deps.sessionApi
 * @param {ReturnType<typeof import('../events/pump.js').createPump>} deps.pump
 * @param {ReturnType<typeof import('../events/entry-mappers.js').createEntryMappers>} deps.mappers
 */
export function registerSessionReadMethods(methods, deps) {
  const { sessionApi, pump, mappers } = deps;

  methods.register('session.list', {
    action: 'session.read',
    handler: async (params) => {
      const items = await loadSummaries();
      const query = normalizeQuery(params?.query);
      const status = typeof params?.status === 'string' ? params.status : null;
      const workspaceId = typeof params?.workspaceId === 'string' ? params.workspaceId : null;
      let filtered = items;
      if (workspaceId) filtered = filtered.filter((item) => item.workspaceId === workspaceId);
      if (query) {
        const needle = query.toLowerCase();
        filtered = filtered.filter((item) => String(item.title ?? '').toLowerCase().includes(needle));
      }
      if (status) {
        filtered = filtered.filter((item) => item.status === status);
      }
      filtered = [...filtered].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
      const limit = clamp(params?.limit ?? DEFAULT_LIMIT, 1, MAX_LIMIT);
      const offset = clamp(parseCursor(params?.cursor), 0, Math.max(0, filtered.length));
      const page = filtered.slice(offset, offset + limit);
      const nextOffset = offset + page.length;
      return {
        items: page,
        nextCursor: nextOffset < filtered.length ? String(nextOffset) : null,
        serverTime: Date.now(),
      };
    },
  });

  methods.register('session.get', {
    action: 'session.read',
    handler: async (params) => {
      const sessionId = requireSessionId(params);
      const items = await loadSummaries();
      const summary = items.find((item) => item.id === sessionId);
      if (!summary) throw rpcError('NOT_FOUND', `unknown session ${sessionId}`);
      /** @type {Record<string, unknown>} */
      let values = {};
      try {
        const projections = await sessionApi.projections(sessionId);
        values = extractValues(projections);
      } catch {
        // Projections are optional; a session that cannot project still renders.
      }
      return {
        session: summary,
        projections: {
          inbox: values.inbox ?? null,
          modelSelection: values.modelSelection ?? null,
          agentPreset: values.agentPreset ?? null,
          title: values.title ?? summary.title,
        },
      };
    },
  });

  methods.register('session.page', {
    action: 'session.read',
    handler: async (params) => {
      const sessionId = requireSessionId(params);
      const beforeSeq = params?.beforeSeq === undefined || params.beforeSeq === null ? undefined : Number(params.beforeSeq);
      if (beforeSeq !== undefined && (!Number.isInteger(beforeSeq) || beforeSeq < 0)) {
        throw rpcError('INVALID_ARGUMENT', 'beforeSeq must be a non-negative integer');
      }
      const maxMessages = clamp(params?.maxMessages ?? 50, 1, MAX_LIMIT);
      const page = await sessionApi.page({ sessionId, beforeSeq, maxMessages });
      const entries = [];
      for (const record of page.records) {
        const event = record?.event ?? record;
        const entry = mappers.map(event);
        if (entry) entries.push(entry);
      }
      return {
        entries,
        hasMore: page.hasMore === true,
        cursor: entries.length > 0 ? entries[0].es : null,
      };
    },
  });

  /**
   * Fetch the full DSH header list and fold in live state from the pump.
   * @returns {Promise<object[]>}
   */
  async function loadSummaries() {
    const raw = await sessionApi.list();
    const result = [];
    for (const item of raw) {
      const sessionId = item?.sessionId;
      if (typeof sessionId !== 'string') continue;
      const cached = pump.summaryOf(sessionId);
      const summary = toProtocolSummary(item, {
        status: pump.statusOf(sessionId) ?? undefined,
        title: cached?.title ?? undefined,
        model: cached?.model ?? undefined,
      });
      result.push(pump.upsertSummary(summary));
    }
    return result;
  }
}

/**
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
export function extractValues(value) {
  if (!value || typeof value !== 'object') return {};
  const projection = /** @type {any} */ (value);
  if (projection.values && typeof projection.values === 'object') return projection.values;
  return {};
}

/**
 * @param {any} params
 * @returns {string}
 */
function requireSessionId(params) {
  if (!params || typeof params.sessionId !== 'string' || !params.sessionId) {
    throw rpcError('INVALID_ARGUMENT', 'sessionId is required');
  }
  return params.sessionId;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeQuery(value) {
  return typeof value === 'string' ? value.trim().slice(0, 120) : '';
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function parseCursor(value) {
  if (value === undefined || value === null || value === '') return 0;
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : 0;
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
