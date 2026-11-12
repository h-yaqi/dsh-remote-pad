/**
 * Cordis event-source adapter: the only module that knows the raw Host event
 * names and their options. The pump consumes the narrow callbacks exposed here.
 *
 * `global: true` is required because the plugin must observe sessions and agents
 * created before (and outside) its own fiber scope. The plugin never registers
 * forwarded Remote events: `api-remotes` owns that singleton.
 */

/**
 * @param {object} ctx Cordis Context
 * @param {{warn: Function}} [log]
 */
export function createEventSource(ctx, log = { warn() {} }) {
  /** @type {Array<() => void>} */
  const disposers = [];
  let disposed = false;

  /**
   * @param {string} name
   * @param {Function} listener
   * @param {object} [options]
   * @returns {() => void}
   */
  function on(name, listener, options = { global: true }) {
    /** @type {() => void} */
    let off = () => {};
    try {
      off = ctx.on(name, listener, options);
    } catch (error) {
      log.warn('dsh-remote: cannot subscribe to %s (%s)', name, String(error && error.message));
    }
    const disposer = () => {
      try {
        off?.();
      } catch {
        // ignore
      }
    };
    disposers.push(disposer);
    return disposer;
  }

  /**
   * @param {(session: object, event: object) => void} fn
   */
  function onSessionEvent(fn) {
    return on('session/event', (session, event) => {
      try {
        fn(session, event);
      } catch (error) {
        log.warn('dsh-remote: session/event handler failed (%s)', String(error && error.message));
      }
    });
  }

  /**
   * @param {(payload: {agent?: object, frame?: object}) => void} fn
   */
  function onAssistantStream(fn) {
    return on('agent/assistant-stream', (payload) => {
      try {
        fn(payload ?? {});
      } catch (error) {
        log.warn('dsh-remote: assistant-stream handler failed (%s)', String(error && error.message));
      }
    });
  }

  /**
   * @param {(payload: {agent?: object, status?: string}) => void} fn
   */
  function onAgentStatus(fn) {
    return on('agent/status', (payload) => {
      try {
        fn(payload ?? {});
      } catch (error) {
        log.warn('dsh-remote: agent/status handler failed (%s)', String(error && error.message));
      }
    });
  }

  /**
   * `api-session/*` notifications carry implementation-defined positional args;
   * normalize to `(sessionId, value)` defensively.
   * @param {'added'|'removed'|'status'|'activity'|'error'} kind
   * @param {(sessionId: string|undefined, value: unknown) => void} fn
   */
  function onApiSession(kind, fn) {
    return on(`api-session/${kind}`, (...args) => {
      try {
        fn(normalizeApiSessionArgs(args), args[0]);
      } catch (error) {
        log.warn('dsh-remote: api-session/%s handler failed (%s)', kind, String(error && error.message));
      }
    });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const disposer of disposers.reverse()) disposer();
    disposers.length = 0;
  }

  return { onSessionEvent, onAssistantStream, onAgentStatus, onApiSession, dispose };
}

/**
 * @param {unknown[]} args
 * @returns {string|undefined}
 */
function normalizeApiSessionArgs(args) {
  const first = args[0];
  if (typeof first === 'string') return first;
  if (first && typeof first === 'object') {
    const value = /** @type {any} */ (first);
    if (typeof value.sessionId === 'string') return value.sessionId;
    if (typeof value.id === 'string') return value.id;
    if (value.session && typeof value.session.id === 'string') return value.session.id;
  }
  const second = args[1];
  if (second && typeof second === 'object' && typeof (/** @type {any} */ (second).sessionId) === 'string') {
    return /** @type {any} */ (second).sessionId;
  }
  return undefined;
}
