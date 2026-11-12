/**
 * Metadata and approval usecases: `server.info`, `device.self`,
 * `approval.pending`, `approval.answer` (docs/03 §5.1, §5.3).
 */

import os from 'node:os';
import { rpcError } from '../errors.js';

/**
 * @param {import('../gateway/methods.js').MethodRegistry} methods
 * @param {object} deps
 * @param {ReturnType<typeof import('../approval/bridge.js').createApprovalBridge>} deps.bridge
 * @param {ReturnType<typeof import('../adapters/json-device-store.js').createDeviceRegistry>} deps.registry
 * @param {ReturnType<typeof import('../gateway/connections.js').createConnections>} deps.connections
 * @param {ReturnType<typeof import('../events/pump.js').createPump>} deps.pump
 * @param {{version: string, dshVersion: string}} deps.meta
 * @param {ReturnType<typeof import('../config.js').loadConfig>} deps.config
 */
export function registerMetaMethods(methods, deps) {
  const { bridge, registry, connections, pump, meta, config } = deps;

  methods.register('server.info', {
    action: 'session.read',
    handler: async () => ({
      version: meta.version,
      dshVersion: meta.dshVersion,
      hostName: safeHostname(),
      os: `${process.platform}-${process.arch}`,
      uptimeMs: Math.round(process.uptime() * 1000),
      pairedDevices: registry.list().filter((device) => !device.revokedAt).length,
      onlineDevices: connections.onlineDeviceIds().size,
    }),
  });

  methods.register('device.self', {
    action: 'session.read',
    handler: async (_params, context) => {
      const device = context.connection.device;
      return {
        id: device.id,
        name: device.name,
        role: device.role,
        actions: actionsForRole(device.role),
        pairedAt: device.pairedAt ?? null,
        lastSeenAt: device.lastSeenAt ?? null,
      };
    },
  });

  methods.register('approval.pending', {
    action: 'approval.read',
    handler: async (params) => {
      const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : undefined;
      return bridge.pending({ sessionId });
    },
  });

  methods.register('approval.answer', {
    action: 'approval.answer',
    handler: async (params, context) => {
      if (!params || typeof params !== 'object') throw rpcError('INVALID_ARGUMENT', 'approval params are required');
      const decision = params.decision;
      if (decision !== 'allow' && decision !== 'deny') {
        throw rpcError('INVALID_ARGUMENT', 'decision must be "allow" or "deny"');
      }
      if (config.requireDesktopConfirm && decision === 'allow') {
        // Documented MVP limitation: the phone still gets an answer, but the
        // bridge delegates the grant to the desktop UI instead of granting alone.
      }
      return bridge.answer({
        id: typeof params.id === 'string' ? params.id : undefined,
        sessionId: typeof params.sessionId === 'string' ? params.sessionId : undefined,
        callId: typeof params.callId === 'string' ? params.callId : undefined,
        decision,
        note: typeof params.note === 'string' ? params.note.slice(0, 500) : undefined,
        deviceId: context.connection.device.id,
      });
    },
  });

  // Keep a reference so the pump stays wired in diagnostics if extended.
  void pump;
}

/** @returns {string} */
function safeHostname() {
  try {
    return os.hostname() || 'localhost';
  } catch {
    return 'localhost';
  }
}

/** @param {string} role */
function actionsForRole(role) {
  // Kept local to avoid importing the auth policy into a usecase: the connection
  // already carries its role, and actions are informational for the App.
  const base = ['session.read', 'workspace.read'];
  if (role === 'operator' || role === 'approver' || role === 'admin') {
    base.push('session.prompt', 'session.cancel', 'session.queue', 'session.create', 'session.model', 'session.write', 'question.answer');
  }
  if (role === 'approver' || role === 'admin') base.push('approval.read', 'approval.answer');
  if (role === 'admin') base.push('device.list', 'device.revoke', 'audit.read', 'settings.write');
  return base;
}
