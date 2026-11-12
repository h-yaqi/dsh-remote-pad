/**
 * RemoteInvoker adapter over `ctx.typertGateway` (docs/04 §5).
 *
 * Each call is mapped to `{namespace, method, args}` with an owner Peer. The
 * gateway validates the descriptor argument names, so the wire names are pinned
 * in one place: the usecases/adapters below.
 *
 * The gateway service is looked up lazily (`ctx.get('typertGateway')`) so a
 * profile without the API gateway still loads: the gateway then reports
 * `degraded: true` and read methods return `VERSION_UNSUPPORTED`.
 */

import { ProtocolError, mapHostError } from '../errors.js';

/** Default per-request Host timeout (docs/03 §8). */
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * @param {object} options
 * @param {() => any} options.getGateway
 * @param {() => any} options.getPeer
 * @param {{warn: Function, info: Function}} [options.log]
 * @param {number} [options.timeoutMs]
 */
export function createInvoker(options) {
  const log = options.log ?? { warn() {}, info() {} };
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  function resolveGateway() {
    const gateway = options.getGateway();
    if (!gateway || typeof gateway.invoke !== 'function') {
      throw new ProtocolError('VERSION_UNSUPPORTED', 'this DSH build does not expose typertGateway', {
        details: { reason: 'capability_missing', capability: 'typertGateway' },
      });
    }
    return gateway;
  }

  /**
   * @param {string} namespace
   * @param {string} method
   * @param {Record<string, unknown>} args
   * @param {AbortSignal} [signal]
   * @returns {Promise<unknown>}
   */
  async function invoke(namespace, method, args, signal) {
    const gateway = resolveGateway();
    const peer = options.getPeer();
    if (!peer) throw new ProtocolError('UNAVAILABLE', 'owner peer is not available', { retryable: true });
    const timeout = signal ? null : AbortSignal.timeout(timeoutMs);
    try {
      return await gateway.invoke({
        namespace,
        method,
        args,
        peer,
        signal: signal ?? timeout ?? undefined,
      });
    } catch (error) {
      throw mapHostError(error);
    }
  }

  /**
   * @param {string} namespace
   * @param {string} method
   * @param {Record<string, unknown>} args
   * @param {AbortSignal} [signal]
   * @returns {AsyncGenerator<unknown>}
   */
  async function* stream(namespace, method, args, signal) {
    const gateway = resolveGateway();
    const peer = options.getPeer();
    if (!peer) throw new ProtocolError('UNAVAILABLE', 'owner peer is not available', { retryable: true });
    const timeout = signal ? null : AbortSignal.timeout(timeoutMs);
    /** @type {AsyncIterable<unknown>|null} */
    let iterable = null;
    try {
      iterable = await gateway.stream({
        namespace,
        method,
        args,
        peer,
        signal: signal ?? timeout ?? undefined,
      });
    } catch (error) {
      throw mapHostError(error);
    }
    try {
      for await (const item of iterable) yield item;
    } catch (error) {
      if (signal?.aborted) return;
      log.warn('dsh-remote: stream %s/%s ended with %s', namespace, method, String(error && error.message));
      throw mapHostError(error);
    }
  }

  return { invoke, stream, isAvailable: () => Boolean(options.getGateway()?.invoke) };
}
