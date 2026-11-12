/**
 * JSON device registry adapter (`$DSH_HOME/dsh-remote/devices.json`).
 *
 * Atomic write: unique temp file in the same directory + rename. Writes are
 * serialized through one promise chain so concurrent pairing/revocation cannot
 * interleave. A corrupt registry fails startup instead of silently forgetting
 * every paired device.
 */

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_ROLE } from '../auth/roles.js';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * Monotonic-ish ULID (time prefix + 16 random Crockford chars).
 * @param {number} [at]
 * @returns {string}
 */
export function newUlid(at = Date.now()) {
  let time = '';
  let remaining = at;
  for (let index = 0; index < 10; index += 1) {
    time = CROCKFORD[remaining % 32] + time;
    remaining = Math.floor(remaining / 32);
  }
  const bytes = randomBytes(16);
  let random = '';
  for (let index = 0; index < 16; index += 1) random += CROCKFORD[bytes[index] % 32];
  return time + random;
}

/**
 * @param {object} options
 * @param {string} options.file absolute `devices.json` path
 * @param {number} [options.maxDevices]
 * @param {{error: Function, warn: Function, info: Function}} [options.log]
 * @param {() => number} [options.now]
 */
export function createDeviceRegistry(options) {
  const file = options.file;
  const maxDevices = options.maxDevices ?? 8;
  const log = options.log ?? { error() {}, warn() {}, info() {} };
  const now = options.now ?? Date.now;

  /** @type {{version: number, devices: object[]}} */
  let state = { version: 1, devices: [] };
  /** @type {Promise<void>} */
  let writeChain = Promise.resolve();
  let loaded = false;
  let lastWriteError = null;

  function load() {
    if (loaded) return;
    loaded = true;
    try {
      const text = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(text);
      if (!parsed || !Array.isArray(parsed.devices)) throw new Error('missing devices array');
      state = { version: parsed.version ?? 1, devices: parsed.devices.filter(isDeviceRecord) };
      log.info('dsh-remote: loaded %d paired device(s)', state.devices.length);
    } catch (error) {
      if (error && error.code === 'ENOENT') return;
      log.error('dsh-remote: devices.json is unreadable (%s); refusing to start', String(error && error.message));
      throw new Error(`dsh-remote: cannot read device registry ${file}: ${String(error && error.message)}`);
    }
  }

  /** @returns {Promise<void>} */
  function persist() {
    const snapshot = JSON.stringify({ version: 1, devices: state.devices }, null, 2);
    const directory = path.dirname(file);
    writeChain = writeChain.then(async () => {
      await fs.promises.mkdir(directory, { recursive: true });
      const temp = path.join(directory, `.devices.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
      await fs.promises.writeFile(temp, snapshot, { mode: 0o600 });
      await fs.promises.rename(temp, file);
      lastWriteError = null;
    }).catch((error) => {
      lastWriteError = error;
      log.error('dsh-remote: failed to persist devices.json: %s', String(error && error.message));
      throw error;
    });
    return writeChain;
  }

  function activeDevices() {
    return state.devices.filter((device) => !device.revokedAt);
  }

  /**
   * @param {object} record
   * @returns {Promise<object>}
   */
  async function add(record) {
    load();
    const existing = record.publicKey ? state.devices.find((device) => device.publicKey === record.publicKey) : undefined;
    if (existing) {
      if (existing.revokedAt) throw new Error('device key was revoked; clear the device record before re-pairing');
      existing.lastSeenAt = now();
      existing.lastIp = record.lastIp ?? existing.lastIp;
      existing.appVersion = record.appVersion ?? existing.appVersion;
      existing.name = record.name ?? existing.name;
      await persist();
      return { ...existing };
    }
    if (activeDevices().length >= maxDevices) throw new Error(`device limit reached (${maxDevices})`);
    const device = {
      id: record.id ?? newUlid(now()),
      name: sanitizeText(record.name) || 'Android device',
      platform: sanitizeText(record.platform) || 'android',
      appVersion: sanitizeText(record.appVersion) || '0.1.0',
      publicKey: String(record.publicKey),
      role: record.role ?? DEFAULT_ROLE,
      pairedAt: record.pairedAt ?? now(),
      lastSeenAt: record.lastSeenAt ?? null,
      lastIp: record.lastIp ?? null,
      revokedAt: null,
    };
    state.devices.push(device);
    await persist();
    return { ...device };
  }

  /**
   * @param {string} id
   * @returns {object|undefined}
   */
  function find(id) {
    load();
    const device = state.devices.find((entry) => entry.id === id);
    return device ? { ...device } : undefined;
  }

  /**
   * @param {string} publicKey
   * @returns {object|undefined}
   */
  function findByPublicKey(publicKey) {
    load();
    const device = state.devices.find((entry) => entry.publicKey === publicKey);
    return device ? { ...device } : undefined;
  }

  /** @returns {object[]} */
  function list() {
    load();
    return state.devices.map((device) => ({ ...device }));
  }

  /**
   * @param {string} id
   * @returns {Promise<boolean>}
   */
  async function revoke(id) {
    load();
    const device = state.devices.find((entry) => entry.id === id);
    if (!device) return false;
    if (!device.revokedAt) {
      device.revokedAt = now();
      await persist();
    }
    return true;
  }

  /**
   * @param {string} id
   * @param {object} patch
   * @returns {Promise<object|null>}
   */
  async function update(id, patch) {
    load();
    const device = state.devices.find((entry) => entry.id === id);
    if (!device) return null;
    for (const [key, value] of Object.entries(patch)) {
      if (['lastSeenAt', 'lastIp', 'name', 'role', 'appVersion'].includes(key)) device[key] = value;
    }
    await persist();
    return { ...device };
  }

  /**
   * Delete a revoked record permanently (panel "彻底删除").
   * @param {string} id
   * @returns {Promise<boolean>}
   */
  async function remove(id) {
    load();
    const index = state.devices.findIndex((entry) => entry.id === id);
    if (index < 0) return false;
    if (!state.devices[index].revokedAt) throw new Error('device must be revoked before removal');
    state.devices.splice(index, 1);
    await persist();
    return true;
  }

  return {
    file,
    load,
    add,
    find,
    findByPublicKey,
    list,
    revoke,
    update,
    remove,
    activeCount: () => activeDevices().length,
    lastWriteError: () => lastWriteError,
  };
}

/**
 * @param {unknown} device
 * @returns {boolean}
 */
function isDeviceRecord(device) {
  return Boolean(
    device &&
      typeof device === 'object' &&
      typeof (/** @type {any} */ (device).id) === 'string' &&
      typeof /** @type {any} */ (device).publicKey === 'string',
  );
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function sanitizeText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 120);
}
