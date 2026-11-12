/**
 * Owner-only panel routes (`/api/dsh-remote/*`) registered through
 * `ctx.connection.fetch.register` (docs/04 §12.1).
 *
 * Every route is served only to owner Peers (the desktop browser); the phone
 * never sees them. The Client half polls `/state` every 2 s.
 */

import { isRole } from './auth/roles.js';
import { PLUGIN_VERSION } from './meta.js';

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

/**
 * @param {object} ctx Cordis Context
 * @param {object} deps
 * @param {any} deps.config
 * @param {any} deps.log
 * @param {string} deps.dataDir
 * @param {string} deps.version
 * @param {string} deps.dshVersion
 * @param {() => any} deps.getGateway
 * @param {() => any} deps.getAuth
 * @param {() => any} deps.getRegistry
 * @param {() => any} deps.getConnections
 * @param {() => any} deps.getBridge
 */
export function registerPanel(ctx, deps) {
  const { config, log } = deps;
  const fetchRegistry = ctx?.connection?.fetch;
  if (!fetchRegistry || typeof fetchRegistry.register !== 'function') {
    log?.warn?.('dsh-remote: connection.fetch is unavailable; settings panel routes are disabled');
    return;
  }

  /**
   * @param {string} path
   * @param {'GET'|'POST'} method
   * @param {(request: Request) => Promise<object>|object} handler
   */
  function route(path, method, handler) {
    try {
      ctx.effect(
        () =>
          fetchRegistry.register({
            path,
            methods: [method],
            requestBody: 'buffered',
            fetch: async (request) => {
              try {
                const body = await handler(request);
                return json(body);
              } catch (error) {
                log?.warn?.('dsh-remote: panel route %s failed (%s)', path, String(error && error.message));
                return json({ ok: false, error: String((error && error.message) || error) }, error?.status ?? 500);
              }
            },
          }),
        `dsh-remote: panel route ${path}`,
      );
    } catch (error) {
      log?.warn?.('dsh-remote: cannot register panel route %s (%s)', path, String(error && error.message));
    }
  }

  route('/api/dsh-remote/state', 'GET', () => state(deps));
  route('/api/dsh-remote/pair/open', 'POST', () => {
    const gateway = deps.getGateway();
    if (!gateway) return { ok: false, enabled: false, error: 'gateway is not running (plugin disabled)' };
    gateway.openPairing();
    return { ok: true, pairing: gateway.pairingPayload() };
  });
  route('/api/dsh-remote/pair/confirm', 'POST', async (request) => {
    const body = await readBody(request);
    const auth = deps.getAuth();
    if (!auth) throw httpError(503, 'plugin is disabled');
    const pairingId = requireString(body.pairingId, 'pairingId');
    const approved = body.approved === true;
    const result = await auth.confirmPairing(pairingId, approved);
    if (!result) throw httpError(404, 'unknown pairing request');
    return { ok: true, pairingId, state: result.state, deviceId: result.deviceId, role: result.role };
  });
  route('/api/dsh-remote/device/revoke', 'POST', async (request) => {
    const body = await readBody(request);
    const auth = deps.getAuth();
    const connections = deps.getConnections();
    if (!auth) throw httpError(503, 'plugin is disabled');
    const deviceId = requireString(body.deviceId, 'deviceId');
    const result = await auth.revoke(deviceId);
    if (!result.revoked) throw httpError(404, 'unknown device');
    const connection = connections?.connectionFor(deviceId);
    if (connection && !connection.closed) {
      connection.sendEvent('device.revoked', { deviceId });
      connection.close(4401, 'device revoked');
    }
    return { ok: true, deviceId, revoked: true };
  });
  route('/api/dsh-remote/device/role', 'POST', async (request) => {
    const body = await readBody(request);
    const registry = deps.getRegistry();
    if (!registry) throw httpError(503, 'plugin is disabled');
    const deviceId = requireString(body.deviceId, 'deviceId');
    if (!isRole(body.role)) throw httpError(400, 'role must be viewer|operator|approver|admin');
    const updated = await registry.update(deviceId, { role: body.role });
    if (!updated) throw httpError(404, 'unknown device');
    return { ok: true, device: publicDevice(updated) };
  });
  route('/api/dsh-remote/approval-mode', 'POST', async (request) => {
    const body = await readBody(request);
    const bridge = deps.getBridge();
    if (!bridge) throw httpError(503, 'plugin is disabled');
    if (!['phone-first', 'observe', 'off'].includes(body.mode)) {
      throw httpError(400, 'mode must be phone-first|observe|off');
    }
    bridge.setMode(body.mode);
    return { ok: true, approvalMode: body.mode, persisted: false };
  });
  route('/api/dsh-remote/diagnose', 'GET', () => {
    const gateway = deps.getGateway();
    const stateValue = state(deps);
    return {
      ok: true,
      diagnostics: {
        ...stateValue.diagnostics,
        gateway: gateway ? gateway.snapshot() : null,
      },
    };
  });
}

/**
 * @param {any} deps
 * @returns {object}
 */
function state(deps) {
  const gateway = deps.getGateway();
  const auth = deps.getAuth();
  const registry = deps.getRegistry();
  const connections = deps.getConnections();
  const bridge = deps.getBridge();
  const gatewayState = gateway ? gateway.snapshot() : null;
  const pairing = gatewayState?.pairing ?? { open: false };
  const devices = registry
    ? registry.list().map((device) => ({
        ...publicDevice(device),
        online: Boolean(connections?.onlineDeviceIds().has(device.id)),
      }))
    : [];
  return {
    ok: true,
    enabled: deps.config.enabled === true,
    version: deps.version,
    dataDir: deps.dataDir,
    listenUrl: gatewayState?.listenUrl ?? null,
    host: gatewayState?.host ?? null,
    port: gatewayState?.port ?? deps.config.port,
    tls: {
      mode: gatewayState?.tlsMode ?? deps.config.tls.mode,
      source: gatewayState?.tlsSource ?? null,
      sha256: gatewayState?.spkiSha256 ?? null,
      short: gatewayState?.spkiSha256 ? shortCode(gatewayState.spkiSha256) : null,
      notAfter: gatewayState?.tlsNotAfter ?? null,
      insecure: gatewayState?.insecure ?? false,
    },
    pairing,
    pendingPairings: auth ? auth.pendingPairings().filter((entry) => entry.state === 'pending').map(safePairing) : [],
    devices,
    onlineDevices: devices.filter((device) => device.online).length,
    policy: {
      pairConfirm: deps.config.pairConfirm,
      approvalMode: deps.config.approvalMode,
      approvalTimeoutMs: deps.config.approvalTimeoutMs,
      approvalTools: deps.config.approvalTools,
      requireDesktopConfirm: deps.config.requireDesktopConfirm,
      maxDevices: deps.config.maxDevices,
      maxStreamsPerDevice: deps.config.maxStreamsPerDevice,
    },
    diagnostics: {
      pluginVersion: deps.version,
      testedDshVersion: deps.testedDshVersion ?? PLUGIN_VERSION,
      dshVersion: deps.dshVersion,
      degraded: gatewayState?.degraded ?? true,
      listening: gatewayState?.listening ?? false,
      startedAt: gatewayState?.startedAt ?? null,
      lastError: gatewayState?.lastError ?? null,
      pendingApprovals: bridge ? bridge.pendingCount() : 0,
      dataDir: deps.dataDir,
    },
  };
}

/**
 * @param {any} device
 * @returns {object}
 */
function publicDevice(device) {
  return {
    id: device.id,
    name: device.name,
    platform: device.platform,
    appVersion: device.appVersion,
    role: device.role,
    pairedAt: device.pairedAt,
    lastSeenAt: device.lastSeenAt,
    lastIp: device.lastIp,
    revokedAt: device.revokedAt,
  };
}

/**
 * @param {any} entry
 * @returns {object}
 */
function safePairing(entry) {
  return {
    pairingId: entry.pairingId,
    state: entry.state,
    name: entry.device?.name,
    platform: entry.device?.platform,
    expiresAt: entry.expiresAt,
  };
}

/**
 * @param {string} spkiBase64Url
 * @returns {string}
 */
function shortCode(spkiBase64Url) {
  const hex = Buffer.from(spkiBase64Url, 'base64url').toString('hex').toUpperCase();
  return hex.slice(0, 16).replace(/(.{4})(?=.)/g, '$1-');
}

/**
 * @param {Request} request
 * @returns {Promise<any>}
 */
async function readBody(request) {
  try {
    const text = await request.text();
    if (!text) return {};
    return JSON.parse(text);
  } catch {
    throw httpError(400, 'invalid JSON body');
  }
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {string}
 */
function requireString(value, field) {
  if (typeof value !== 'string' || !value) throw httpError(400, `${field} is required`);
  return value;
}

/**
 * @param {number} status
 * @param {string} message
 * @returns {Error & {status: number}}
 */
function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

/**
 * @param {object} body
 * @param {number} [status]
 * @returns {Response}
 */
function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}
