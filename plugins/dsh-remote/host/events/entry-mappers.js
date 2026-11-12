/**
 * DSH session events -> protocol `SessionEntry` mappers (docs/03 §6.2).
 *
 * The registry is open: `register(type, mapper)` adds a mapping without touching
 * the pump or the gateway. Unknown DSH event types become `unknown` +
 * `ignorable:true`, which every client is required to skip. Mappers return
 * `null` for events that are not part of the mobile surface (step boundaries).
 */

/**
 * @typedef {(event: any) => object|null} EntryMapper
 */

/**
 * @returns {{map: (event: any) => object|null, register: (type: string, mapper: EntryMapper) => void, types: () => string[]}}
 */
export function createEntryMappers() {
  /** @type {Map<string, EntryMapper>} */
  const mappers = new Map();

  registerDefaultMappers(mappers);

  return {
    map(event) {
      if (!event || typeof event !== 'object' || typeof event.type !== 'string') return null;
      const mapper = mappers.get(event.type);
      if (!mapper) {
        return {
          kind: 'entry',
          es: event.seq,
          type: 'unknown',
          name: typeof event.ignorable === 'boolean' ? event.type : event.type,
          ignorable: true,
        };
      }
      let entry;
      try {
        entry = mapper(event);
      } catch {
        entry = null;
      }
      if (!entry) return null;
      return { kind: 'entry', es: event.seq, ...entry };
    },
    register(type, mapper) {
      if (typeof type !== 'string' || typeof mapper !== 'function') {
        throw new Error('dsh-remote: entry mapper requires a type string and a function');
      }
      mappers.set(type, mapper);
    },
    types: () => [...mappers.keys()],
  };
}

/**
 * @param {Map<string, EntryMapper>} mappers
 */
function registerDefaultMappers(mappers) {
  mappers.set('turn/start', (event) => ({ type: 'turn.start', turn: event.data?.turn }));

  mappers.set('turn/end', (event) => ({
    type: 'turn.end',
    turn: event.data?.turn,
    reason: normalizeTurnEndReason(event.data?.reason),
  }));

  mappers.set('user/message', (event) => {
    const message = event.data ?? {};
    return {
      type: 'user',
      blocks: mapBlocks(message.content),
      messageId: message.id,
    };
  });

  mappers.set('assistant/message', (event) => {
    const data = event.data ?? {};
    const message = data.message ?? {};
    return {
      type: 'assistant',
      blocks: mapBlocks(message.content),
      messageId: message.id,
      turn: data.turn,
      step: data.step,
      usage: data.usage ?? undefined,
      interrupted: data.interrupted === true ? true : undefined,
    };
  });

  mappers.set('tool/call', (event) => {
    const data = event.data ?? {};
    return {
      type: 'tool.call',
      callId: data.callId,
      name: data.name,
      args: typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? ''),
      turn: data.turn,
      step: data.step,
    };
  });

  mappers.set('tool/result', (event) => {
    const data = event.data ?? {};
    const message = data.message ?? {};
    const error = data.error;
    return {
      type: 'tool.result',
      callId: message.source?.callId ?? data.callId,
      ok: !message.isError && !error,
      blocks: mapBlocks(message.content),
      error: error
        ? { name: error.name, code: error.code, reason: error.reason }
        : undefined,
      meta: data.meta ?? undefined,
    };
  });

  mappers.set('session/title', (event) => ({
    type: 'title',
    title: event.data?.title ?? '',
  }));

  mappers.set('model/selection', (event) => {
    const data = event.data ?? {};
    const selection = data.selection ?? data;
    return {
      type: 'model',
      provider: selection.provider,
      model: selection.model,
      reasoningEffort: selection.reasoningEffort ?? undefined,
    };
  });

  mappers.set('approval/asked', (event) => ({
    type: 'approval.asked',
    toolName: event.data?.toolName,
    callId: event.data?.callId,
    reason: event.data?.reason ?? undefined,
  }));

  mappers.set('approval/decided', (event) => ({
    type: 'approval.decided',
    callId: event.data?.callId,
    outcome: event.data?.outcome,
  }));

  for (const type of ['compaction/start', 'compaction/end', 'compaction/prune', 'compaction/summary']) {
    mappers.set(type, (event) => ({ type: 'compaction', kind: String(event.type).split('/')[1] }));
  }

  // Compaction-adjacent or agent-loop bookkeeping that the phone does not render:
  // mapped to null so they never reach the wire.
  for (const type of [
    'step/start',
    'step/end',
    'request/header',
    'request/context',
    'session/end-seed',
    'agent-preset/selected',
    'working-directory/change',
    'workspace/changes',
    'developer/message',
    'system/message',
    'assistant/attempt',
    'agent/inbox/spliced',
    'session-log-deepseek/delivery-accepted',
  ]) {
    mappers.set(type, () => null);
  }
}

/**
 * @param {unknown} reason
 * @returns {string|undefined}
 */
function normalizeTurnEndReason(reason) {
  if (typeof reason === 'string') return reason;
  if (reason && typeof reason === 'object' && typeof (/** @type {any} */ (reason).kind) === 'string') {
    return /** @type {any} */ (reason).kind;
  }
  return undefined;
}

/**
 * Content blocks -> protocol blocks (flat array, docs/03 §6.2).
 * @param {unknown} content
 * @returns {object[]}
 */
export function mapBlocks(content) {
  if (!Array.isArray(content)) return [];
  /** @type {object[]} */
  const blocks = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const item = /** @type {any} */ (block);
    switch (item.type) {
      case 'text':
        blocks.push({ type: 'text', text: String(item.text ?? '') });
        break;
      case 'reasoning':
        blocks.push({ type: 'reasoning', text: String(item.text ?? '') });
        break;
      case 'tool-call':
        blocks.push({
          type: 'tool-call',
          callId: item.id ?? item.callId,
          name: item.name,
          arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? ''),
        });
        break;
      case 'image': {
        const ref = item.attachment ?? item;
        blocks.push({
          type: 'image',
          attachmentId: ref.attachmentId,
          mediaType: ref.mediaType,
          bytes: ref.bytes,
          width: ref.width,
          height: ref.height,
          name: ref.name,
        });
        break;
      }
      case 'file': {
        const ref = item.attachment ?? item;
        blocks.push({
          type: 'file',
          attachmentId: ref.attachmentId,
          name: ref.name,
          bytes: ref.bytes,
        });
        break;
      }
      default:
        break;
    }
  }
  return blocks;
}
