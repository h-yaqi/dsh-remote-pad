/**
 * SessionReader / SessionWriter / SessionStreamer adapter.
 *
 * Pins the exact DSH Remote wire parameter names for the handful of methods the
 * plugin uses (`session/list` uses `_request`; the rest use `request`). Any DSH
 * upgrade that renames them fails here, not in the protocol or usecases.
 */

/**
 * @param {object} options
 * @param {ReturnType<typeof import('./invoker.js').createInvoker>} options.invoker
 */
export function createSessionApi(options) {
  const invoker = options.invoker;

  /**
   * @param {string} [cursor]
   * @returns {Promise<object[]>}
   */
  async function list(cursor) {
    const value = /** @type {any} */ (
      await invoker.invoke('session', 'list', { _request: cursor ? { cursor } : {} })
    );
    return Array.isArray(value?.items) ? value.items : [];
  }

  /**
   * @param {string} sessionId
   * @returns {Promise<object|null>}
   */
  async function projections(sessionId) {
    const value = /** @type {any} */ (
      await invoker.invoke('session', 'projections', { request: { sessionId } })
    );
    return value ?? null;
  }

  /**
   * @param {{sessionId: string, throughSeq?: number, beforeSeq?: number, maxMessages?: number}} request
   * @returns {Promise<{records: object[], hasMore: boolean, cursor?: number}>}
   */
  async function page(request) {
    const value = /** @type {any} */ (
      await invoker.invoke('session', 'page', {
        request: {
          address: { kind: 'session', sessionId: request.sessionId },
          ...(request.throughSeq !== undefined ? { throughSeq: request.throughSeq } : {}),
          ...(request.beforeSeq !== undefined ? { beforeSeq: request.beforeSeq } : {}),
          maxMessages: request.maxMessages ?? 50,
        },
      })
    );
    return {
      records: Array.isArray(value?.records) ? value.records : [],
      hasMore: value?.hasMore === true,
      cursor: value?.cursor,
    };
  }

  /**
   * @param {{sessionId: string, maxMessages?: number, assistantStream?: true}} request
   * @param {AbortSignal} signal
   * @returns {AsyncIterable<object>}
   */
  function follow(request, signal) {
    return invoker.stream(
      'session',
      'follow',
      {
        request: {
          address: { kind: 'session', sessionId: request.sessionId },
          maxMessages: request.maxMessages ?? 50,
          ...(request.assistantStream ? { assistantStream: true } : {}),
        },
      },
      signal,
    );
  }

  /**
   * @param {object} request `SessionPromptRequest`
   * @param {AbortSignal} [signal]
   */
  async function prompt(request, signal) {
    return invoker.invoke('session', 'prompt', { request }, signal);
  }

  /**
   * @param {string} sessionId
   */
  async function cancel(sessionId) {
    return invoker.invoke('session', 'cancel', { request: { sessionId } });
  }

  return { list, projections, page, follow, prompt, cancel };
}
