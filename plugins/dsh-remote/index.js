/**
 * `@local/dsh-remote` Host half — composition root.
 *
 * A Host plugin that bridges an Android Pad to this DSH desktop:
 * - owns an HTTPS/WSS listener on the LAN (port 52490, self-signed P-256 cert);
 * - pairs devices by public key, no bearer tokens;
 * - serves the `/v1` protocol (docs/03) from DSH's own Remote methods via
 *   `ctx.typertGateway.invoke/stream` with an owner Peer;
 * - pushes session events and answers tool approvals from the phone;
 * - exposes an owner-only `/api/dsh-remote/*` panel surface.
 *
 * Only this file may construct concrete adapters; the rest depends on ports.
 */

import path from 'node:path';

import { loadConfig } from './host/config.js';
import { resolveDataDir } from './host/home.js';
import { resolveNetwork } from './host/network.js';
import { PLUGIN_VERSION, TESTED_DSH_VERSION } from './host/meta.js';
import { toWireError } from './host/errors.js';
import { createDeviceRegistry } from './host/adapters/json-device-store.js';
import { createTlsManager } from './host/adapters/tls.js';
import { createInvoker } from './host/adapters/invoker.js';
import { createSessionApi } from './host/adapters/session-api.js';
import { createEventSource } from './host/adapters/cordis-events.js';
import { createApprovalSeam } from './host/adapters/approval-waterfall.js';
import { createAuth } from './host/auth/index.js';
import { createConnections } from './host/gateway/connections.js';
import { createMethodRegistry } from './host/gateway/methods.js';
import { createGateway } from './host/gateway/index.js';
import { createEntryMappers } from './host/events/entry-mappers.js';
import { createPump } from './host/events/pump.js';
import { createApprovalBridge } from './host/approval/bridge.js';
import { registerAllMethods } from './host/usecases/index.js';
import { registerPanel } from './host/panel-api.js';

export const name = 'dsh-remote';

/** `connection` is required (owner Peers + panel routes); everything else is probed lazily. */
export const inject = ['connection'];

/**
 * Best-effort DSH version detection. The version is informational (health,
 * ready frame, panel diagnostics); capability probes decide behaviour.
 * @param {object} ctx
 * @returns {string}
 */
function detectDshVersion(ctx) {
  for (const key of ['serverInfo', 'appInfo', 'dshInfo', 'harnessInfo']) {
    try {
      const service = ctx.get(key);
      if (service && typeof service.version === 'string' && service.version) return service.version;
      if (service && typeof service.dshVersion === 'string' && service.dshVersion) return service.dshVersion;
    } catch {
      // optional service, ignore
    }
  }
  if (process.env.DSH_VERSION) return String(process.env.DSH_VERSION);
  return TESTED_DSH_VERSION;
}

/**
 * @param {object} ctx Cordis Context
 * @param {unknown} rawConfig Loader config for the `dsh-remote` row
 */
export function apply(ctx, rawConfig) {
  const log = resolveLogger(ctx);
  const config = loadConfig(rawConfig);
  const dataDir = resolveDataDir();
  const network = resolveNetwork(config.listenHost);
  const dshVersion = detectDshVersion(ctx);

  /** @type {Record<string, () => any>} */
  const panelDeps = {
    getGateway: () => null,
    getAuth: () => null,
    getRegistry: () => null,
    getConnections: () => null,
    getBridge: () => null,
  };
  const panelBase = {
    config,
    log,
    dataDir,
    version: PLUGIN_VERSION,
    testedDshVersion: TESTED_DSH_VERSION,
    dshVersion,
  };

  if (!config.enabled) {
    log.info('dsh-remote: disabled in config; the listener stays closed (enable it in Settings > Phone Remote)');
    registerPanel(ctx, { ...panelBase, ...panelDeps });
    return;
  }

  if (!ctx.connection || typeof ctx.connection.createPeer !== 'function') {
    log.error('dsh-remote: ctx.connection.createPeer is unavailable; cannot start the remote gateway');
    registerPanel(ctx, { ...panelBase, ...panelDeps });
    return;
  }

  // ── adapters / ports ──────────────────────────────────────────────────────
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' });
  ctx.effect(
    () => () => {
      try {
        const result = peer.dispose();
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch {
        // peer already gone
      }
    },
    'dsh-remote: owner peer',
  );

  const registry = createDeviceRegistry({
    file: path.join(dataDir, 'devices.json'),
    maxDevices: config.maxDevices,
    log,
  });
  registry.load();

  const auth = createAuth({ registry, config, log });
  const tlsManager = createTlsManager({
    dataDir,
    tls: config.tls,
    sans: { ips: network.ips, dns: network.dns },
    log,
  });
  const invoker = createInvoker({
    getGateway: () => ctx.get('typertGateway'),
    getPeer: () => peer,
    log,
  });
  const sessionApi = createSessionApi({ invoker });
  const events = createEventSource(ctx, log);
  const connections = createConnections({
    log,
    maxStreamsPerDevice: config.maxStreamsPerDevice,
  });
  const mappers = createEntryMappers();
  const pump = createPump({
    config,
    connections,
    mappers,
    events,
    log,
    now: () => Date.now(),
  });
  const seam = createApprovalSeam(ctx, log);
  const bridge = createApprovalBridge({ config, connections, pump, seam, log });

  // ── protocol method table ─────────────────────────────────────────────────
  const methods = createMethodRegistry();
  registerAllMethods(methods, {
    sessionApi,
    pump,
    mappers,
    bridge,
    registry,
    connections,
    config,
    meta: { version: PLUGIN_VERSION, dshVersion },
  });

  const gateway = createGateway({
    config,
    log,
    dataDir,
    auth,
    tlsManager,
    connections,
    methods,
    network,
    getDegraded: () => !invoker.isAvailable(),
    getDshVersion: () => dshVersion,
  });

  // ── lifecycle: pump -> approval bridge -> listener; disposal reverses ────
  ctx.effect(() => pump.start(), 'dsh-remote: event pump');
  ctx.effect(() => bridge.start(), 'dsh-remote: approval bridge');
  ctx.effect(
    async () => {
      try {
        return await gateway.start();
      } catch (error) {
        log.error('dsh-remote: %s', String(error && error.message));
        // Keep the plugin (and panel diagnostics) alive instead of failing the
        // whole fiber: a busy port is a configuration problem, not a crash.
        return () => {};
      }
    },
    'dsh-remote: gateway',
  );

  // Panel must be registered even if the listener later fails so the user can see why.
  panelDeps.getGateway = () => gateway;
  panelDeps.getAuth = () => auth;
  panelDeps.getRegistry = () => registry;
  panelDeps.getConnections = () => connections;
  panelDeps.getBridge = () => bridge;
  panelDeps.getDiagnostics = () => ({
    typertGateway: invoker.isAvailable(),
    peerId: peer.id,
    network,
    lastError: gateway.snapshot().lastError,
  });
  registerPanel(ctx, { ...panelBase, ...panelDeps });

  log.info(
    'dsh-remote: enabled (listen=%s:%d tls=%s pairConfirm=%s approval=%s degraded=%s)',
    network.listenHost,
    config.port,
    config.tls.mode,
    config.pairConfirm,
    config.approvalMode,
    !invoker.isAvailable(),
  );
}

/**
 * @param {object} ctx
 * @returns {{info: Function, warn: Function, error: Function, debug: Function}}
 */
function resolveLogger(ctx) {
  try {
    if (ctx.logger && typeof ctx.logger === 'function') return ctx.logger('dsh-remote');
  } catch {
    // fall through
  }
  const fallback = (...args) => {
    // The plugin runs inside the Host process; console is last-resort diagnostics.
    // eslint-disable-next-line no-console
    console.log(...args);
  };
  return { info: fallback, warn: fallback, error: fallback, debug: () => {} };
}
