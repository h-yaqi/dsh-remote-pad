/**
 * Normalize DSH session summaries into the protocol `SessionSummary` shape
 * (docs/03 §5.2), merging the live status map maintained by the event pump.
 */

/**
 * @param {object} item DSH `SessionSummary` from `session/list`
 * @param {{status?: string, title?: string, model?: object|null, pendingApprovals?: number}} live
 * @returns {object}
 */
export function toProtocolSummary(item, live = {}) {
  const projections = item?.projections?.values ?? {};
  const title = live.title ?? projections.title ?? null;
  const model = live.model ?? toModel(projections.modelSelection) ?? null;
  return {
    id: item?.sessionId ?? item?.id ?? '',
    title: typeof title === 'string' ? title : null,
    workspaceId: item?.workspaceId ?? null,
    cwd: item?.cwd ?? null,
    running: item?.running === true,
    status: live.status ?? (item?.running === true ? 'running' : 'idle'),
    agentAvailable: item?.agentAvailable === true,
    blank: item?.blank === true,
    parentSessionId: item?.parentSessionId ?? null,
    origin: item?.origin ?? null,
    preset: item?.agentPreset ?? projections.agentPreset ?? null,
    model,
    updatedAt: item?.updatedAt ?? null,
    lastPromptAt: projections.sessionListMetadata?.lastPromptAt ?? null,
    pendingApprovals: live.pendingApprovals ?? 0,
    pendingQuestions: 0,
    unreadHint: item?.running === true,
  };
}

/**
 * @param {unknown} selection
 * @returns {{provider: string, model: string, reasoningEffort?: string}|null}
 */
function toModel(selection) {
  if (!selection || typeof selection !== 'object') return null;
  const value = /** @type {any} */ (selection);
  const candidate = value.next ?? value.lastUsed ?? value;
  if (!candidate || typeof candidate !== 'object' || !candidate.provider || !candidate.model) return null;
  return {
    provider: String(candidate.provider),
    model: String(candidate.model),
    reasoningEffort: candidate.reasoningEffort ? String(candidate.reasoningEffort) : undefined,
  };
}

/**
 * Minimal summary used when only an id/status is known (event-driven upsert).
 * @param {{sessionId: string, title?: string, status?: string, running?: boolean, updatedAt?: number}} input
 * @returns {object}
 */
export function minimalSummary(input) {
  return {
    id: input.sessionId,
    title: input.title ?? null,
    workspaceId: null,
    cwd: null,
    running: input.running ?? input.status === 'running',
    status: input.status ?? (input.running ? 'running' : 'idle'),
    agentAvailable: false,
    blank: false,
    parentSessionId: null,
    origin: null,
    preset: null,
    model: null,
    updatedAt: input.updatedAt ?? Date.now(),
    lastPromptAt: null,
    pendingApprovals: 0,
    pendingQuestions: 0,
    unreadHint: false,
  };
}
