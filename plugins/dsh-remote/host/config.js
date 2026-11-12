/**
 * Configuration loading, defaults, and validation.
 *
 * Loader `override` replaces the whole `config` object, so every field is
 * optional here and defaults are applied locally (no schemastery dependency).
 */

/** @typedef {'auto'|'loopback'|string} ListenHost */
/** @typedef {'auto'|'files'|'off'} TlsMode */
/** @typedef {'manual'|'auto'} PairConfirm */
/** @typedef {'phone-first'|'observe'|'off'} ApprovalMode */

/** @type {Readonly<Record<string, unknown>>} */
export const CONFIG_DEFAULTS = Object.freeze({
  enabled: false,
  listenHost: 'auto',
  port: 52490,
  tls: Object.freeze({ mode: 'auto', certFile: null, keyFile: null }),
  pairTtlMs: 120_000,
  pairConfirm: 'manual',
  approvalMode: 'phone-first',
  approvalTimeoutMs: 45_000,
  approvalTools: Object.freeze([]),
  requireDesktopConfirm: false,
  maxDevices: 8,
  maxStreamsPerDevice: 4,
  auditMaxBytes: 10 * 1024 * 1024,
  allowedOrigins: Object.freeze([]),
});

const TLS_MODES = new Set(['auto', 'files', 'off']);
const PAIR_CONFIRM = new Set(['manual', 'auto']);
const APPROVAL_MODES = new Set(['phone-first', 'observe', 'off']);

/**
 * @param {unknown} raw
 * @returns {typeof CONFIG_DEFAULTS & {
 *   enabled: boolean, listenHost: string, port: number, tls: {mode: TlsMode, certFile: string|null, keyFile: string|null},
 *   pairTtlMs: number, pairConfirm: PairConfirm, approvalMode: ApprovalMode, approvalTimeoutMs: number,
 *   approvalTools: string[], requireDesktopConfirm: boolean, maxDevices: number, maxStreamsPerDevice: number,
 *   auditMaxBytes: number, allowedOrigins: string[],
 * }}
 */
export function loadConfig(raw) {
  const input = isObject(raw) ? /** @type {Record<string, any>} */ (raw) : {};
  const enabled = booleanField(input, 'enabled', CONFIG_DEFAULTS.enabled);
  const listenHost = stringField(input, 'listenHost', CONFIG_DEFAULTS.listenHost);
  const port = integerField(input, 'port', CONFIG_DEFAULTS.port, 0, 65_535);
  const tls = tlsField(input.tls);
  const pairTtlMs = integerField(input, 'pairTtlMs', CONFIG_DEFAULTS.pairTtlMs, 10_000, 3_600_000);
  const pairConfirm = enumField(input, 'pairConfirm', PAIR_CONFIRM, CONFIG_DEFAULTS.pairConfirm);
  const approvalMode = enumField(input, 'approvalMode', APPROVAL_MODES, CONFIG_DEFAULTS.approvalMode);
  const approvalTimeoutMs = integerField(
    input,
    'approvalTimeoutMs',
    CONFIG_DEFAULTS.approvalTimeoutMs,
    5_000,
    600_000,
  );
  const approvalTools = stringArrayField(input, 'approvalTools', CONFIG_DEFAULTS.approvalTools);
  const requireDesktopConfirm = booleanField(input, 'requireDesktopConfirm', CONFIG_DEFAULTS.requireDesktopConfirm);
  const maxDevices = integerField(input, 'maxDevices', CONFIG_DEFAULTS.maxDevices, 1, 64);
  const maxStreamsPerDevice = integerField(input, 'maxStreamsPerDevice', CONFIG_DEFAULTS.maxStreamsPerDevice, 1, 16);
  const auditMaxBytes = integerField(input, 'auditMaxBytes', CONFIG_DEFAULTS.auditMaxBytes, 65_536, 512 * 1024 * 1024);
  const allowedOrigins = stringArrayField(input, 'allowedOrigins', CONFIG_DEFAULTS.allowedOrigins);

  if (port === 0 && !process.env.DSH_REMOTE_TEST_ALLOW_EPHEMERAL) {
    // 0 = OS-assigned (tests only); the pairing payload would embed a port that
    // changes on restart, so production config validation rejects it.
    throw new Error('dsh-remote config: port must be 1-65535 (0 = OS-assigned is test-only)');
  }
  if (listenHost !== 'auto' && listenHost !== 'loopback' && !isIpv4(listenHost)) {
    throw new Error('dsh-remote config: listenHost must be "auto", "loopback" or a dotted IPv4 literal');
  }
  if (tls.mode === 'files' && (!tls.certFile || !tls.keyFile)) {
    throw new Error('dsh-remote config: tls.mode="files" requires tlsCertFile and tlsKeyFile');
  }

  return {
    enabled,
    listenHost,
    port,
    tls,
    pairTtlMs,
    pairConfirm,
    approvalMode,
    approvalTimeoutMs,
    approvalTools,
    requireDesktopConfirm,
    maxDevices,
    maxStreamsPerDevice,
    auditMaxBytes,
    allowedOrigins,
  };
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {Record<string, any>} input
 * @param {string} key
 * @param {boolean} fallback
 * @returns {boolean}
 */
function booleanField(input, key, fallback) {
  const value = input[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new Error(`dsh-remote config: ${key} must be a boolean`);
  return value;
}

/**
 * @param {Record<string, any>} input
 * @param {string} key
 * @param {string} fallback
 * @returns {string}
 */
function stringField(input, key, fallback) {
  const value = input[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !value.trim()) throw new Error(`dsh-remote config: ${key} must be a non-empty string`);
  return value.trim();
}

/**
 * @param {Record<string, any>} input
 * @param {string} key
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function integerField(input, key, fallback, min, max) {
  const value = input[key];
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`dsh-remote config: ${key} must be an integer in [${min}, ${max}]`);
  }
  return value;
}

/**
 * @param {Record<string, any>} input
 * @param {string} key
 * @param {Set<string>} allowed
 * @param {string} fallback
 * @returns {string}
 */
function enumField(input, key, allowed, fallback) {
  const value = input[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !allowed.has(value)) {
    throw new Error(`dsh-remote config: ${key} must be one of ${[...allowed].map((v) => `"${v}"`).join(', ')}`);
  }
  return value;
}

/**
 * @param {Record<string, any>} input
 * @param {string} key
 * @param {readonly string[]} fallback
 * @returns {string[]}
 */
function stringArrayField(input, key, fallback) {
  const value = input[key];
  if (value === undefined) return [...fallback];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`dsh-remote config: ${key} must be an array of strings`);
  }
  return [...value];
}

/**
 * @param {unknown} value
 * @returns {{mode: TlsMode, certFile: string|null, keyFile: string|null}}
 */
function tlsField(value) {
  if (value === undefined) return { mode: 'auto', certFile: null, keyFile: null };
  if (typeof value === 'string') {
    if (!TLS_MODES.has(value)) throw new Error(`dsh-remote config: tls must be one of ${[...TLS_MODES].join(', ')}`);
    return { mode: /** @type {TlsMode} */ (value), certFile: null, keyFile: null };
  }
  if (!isObject(value)) throw new Error('dsh-remote config: tls must be a string or an object');
  const modeInput = value.mode ?? 'auto';
  if (!TLS_MODES.has(modeInput)) throw new Error(`dsh-remote config: tls.mode must be one of ${[...TLS_MODES].join(', ')}`);
  return {
    mode: /** @type {TlsMode} */ (modeInput),
    certFile: nullableString(value.certFile ?? value.tlsCertFile),
    keyFile: nullableString(value.keyFile ?? value.tlsKeyFile),
  };
}

/**
 * @param {unknown} value
 * @returns {string|null}
 */
function nullableString(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new Error('dsh-remote config: tls file paths must be strings');
  return value;
}

/**
 * @param {string} value
 * @returns {boolean}
 */
export function isIpv4(value) {
  const parts = String(value).split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}
