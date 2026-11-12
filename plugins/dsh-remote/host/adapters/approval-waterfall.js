/**
 * ApprovalSeam adapter: register a prepended, global waterfall listener on
 * `approval/request`.
 *
 * The one hard requirement (docs/04 §10.2): the handler must decide synchronously
 * whether to claim the request; returning an outcome claims it, calling `next()`
 * delegates to the desktop UI. Never call `next()` and later return an outcome.
 */

/**
 * @param {object} ctx Cordis Context
 * @param {{info: Function, warn: Function}} [log]
 */
export function createApprovalSeam(ctx, log = { info() {}, warn() {} }) {
  /**
   * @param {(request: object, next: () => Promise<string>) => Promise<string|undefined>} handler
   * @returns {() => void}
   */
  function start(handler) {
    /** @type {() => void} */
    let off = () => {};
    try {
      off = ctx.on(
        'approval/request',
        async (request, next) => {
          try {
            return await handler(request, next);
          } catch (error) {
            log.warn('dsh-remote: approval handler failed; delegating to desktop (%s)', String(error && error.message));
            try {
              return await next();
            } catch {
              return 'unavailable';
            }
          }
        },
        { prepend: true, global: true },
      );
    } catch (error) {
      log.warn('dsh-remote: cannot register approval answerer (%s)', String(error && error.message));
      return () => {};
    }
    return () => {
      try {
        off?.();
      } catch {
        // ignore
      }
    };
  }

  return { start };
}
