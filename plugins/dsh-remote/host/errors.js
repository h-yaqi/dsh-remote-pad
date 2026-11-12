/**
 * Protocol errors (`/v1` v1 error vocabulary) and DSH error mapping.
 *
 * The gateway never leaks a raw DSH error: every failure becomes a
 * {@link ProtocolError} whose `code` is one of the codes in docs/03 §7.
 */

/** @typedef {{code: string, msg: string, retryable?: boolean, details?: Record<string, unknown>}} WireError */

/** Protocol code -> HTTP status (`0` = transport close only). */
export const HTTP_STATUS = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INVALID_ARGUMENT: 400,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  VERSION_UNSUPPORTED: 426,
  RESYNC_REQUIRED: 409,
  UNAVAILABLE: 503,
  TIMEOUT: 504,
  TOO_LARGE: 413,
  INTERNAL: 500,
};

export class ProtocolError extends Error {
  /**
   * @param {keyof typeof HTTP_STATUS} code
   * @param {string} msg
   * @param {{details?: Record<string, unknown>, retryable?: boolean, status?: number}} [options]
   */
  constructor(code, msg, options = {}) {
    super(msg);
    this.name = 'ProtocolError';
    this.code = code;
    this.details = options.details;
    this.retryable = options.retryable === true;
    this.status = options.status ?? HTTP_STATUS[code] ?? 500;
  }

  /** @returns {WireError} */
  toWire() {
    /** @type {WireError} */
    const wire = { code: this.code, msg: this.message };
    if (this.retryable) wire.retryable = true;
    if (this.details !== undefined) wire.details = this.details;
    return wire;
  }
}

/**
 * @param {keyof typeof HTTP_STATUS} code
 * @param {string} msg
 * @param {{details?: Record<string, unknown>, retryable?: boolean}} [options]
 */
export function rpcError(code, msg, options) {
  return new ProtocolError(code, msg, options);
}

/** DSH error code prefixes from docs/03 §7. */
const HOST_CODE_MAP = [
  [/^gateway\/(input-invalid|bad-request|arguments-invalid)$/, 'INVALID_ARGUMENT'],
  [/^gateway\/(peer-disposed|uplink-overflow|service-unavailable|invocation-unavailable)$/, 'UNAVAILABLE'],
  [/^gateway\/method-unavailable$/, 'VERSION_UNSUPPORTED'],
  [/^remote-access\/denied$/, 'FORBIDDEN'],
  [/^session\/not-found$/, 'NOT_FOUND'],
  [/^session\/attachment-invalid$/, 'INVALID_ARGUMENT'],
  [/^session\/steer-unavailable$/, 'CONFLICT'],
  [/^session\/model-unavailable$/, 'FORBIDDEN'],
  [/^session\/agent-preset-locked$/, 'CONFLICT'],
  [/^(gateway\/)?timeout/, 'TIMEOUT'],
  [/^abort/, 'TIMEOUT'],
];

/**
 * Map an arbitrary thrown value (usually a DSH/Typert error) to a
 * {@link ProtocolError}. Unknown errors become `INTERNAL` with `details.hostCode`.
 * @param {unknown} error
 * @returns {ProtocolError}
 */
export function mapHostError(error) {
  if (error instanceof ProtocolError) return error;
  const code = readErrorCode(error);
  for (const [pattern, protocolCode] of HOST_CODE_MAP) {
    if (typeof code === 'string' && pattern.test(code)) {
      return new ProtocolError(protocolCode, readMessage(error), { details: { hostCode: code } });
    }
  }
  if (isAbort(error)) return new ProtocolError('TIMEOUT', 'desktop request aborted', { retryable: true });
  /** @type {Record<string, unknown>} */
  const details = {};
  if (typeof code === 'string') details.hostCode = code;
  return new ProtocolError('INTERNAL', readMessage(error) || 'internal plugin error', { details });
}

/**
 * @param {unknown} error
 * @returns {WireError}
 */
export function toWireError(error) {
  return mapHostError(error).toWire();
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
export function isAbort(error) {
  const name = typeof error === 'object' && error !== null ? String(/** @type {any} */ (error).name ?? '') : '';
  return name === 'AbortError' || name === 'TimeoutError';
}

/**
 * @param {unknown} error
 * @returns {string | undefined}
 */
export function readErrorCode(error) {
  if (typeof error !== 'object' || error === null) return undefined;
  const value = /** @type {any} */ (error);
  if (typeof value.code === 'string') return value.code;
  if (typeof value.details?.code === 'string') return value.details.code;
  if (typeof value.error?.code === 'string') return value.error.code;
  return undefined;
}

/**
 * @param {unknown} error
 * @returns {string}
 */
export function readMessage(error) {
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && error !== null && typeof (/** @type {any} */ (error).message) === 'string') {
    return /** @type {any} */ (error).message;
  }
  return String(error);
}
