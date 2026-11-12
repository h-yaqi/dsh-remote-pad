/**
 * HTTPS/WSS gateway for the `/v1` remote protocol (docs/03).
 *
 * The gateway owns transport and protocol framing only: identity comes from
 * `auth`, session data from registered `methods` usecases, and event fan-out
 * from the event pump (which talks to `connections` directly).
 *
 * Lifecycle: `start()` returns a disposer. Startup failures (port in use, TLS
 * generation failure) reject with an actionable message and leave nothing
 * listening.
 */

import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

import { CAPS, PLUGIN_VERSION, PROTO } from '../meta.js';
import { qrSvgFor, svgDataUri } from '../adapters/qr.js';
import { rpcError, toWireError, HTTP_STATUS } from '../errors.js';
import { can } from '../auth/roles.js';
import {
  CLOSE_CODE,
  MAX_FRAME_BYTES,
  handshakeResponse,
  validateHandshake,
} from './ws-codec.js';

const MAX_BODY_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const AUTH_DEADLINE_MS = 10_000;
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_MAX = 4096;
const PAIR_ATTEMPTS_PER_MINUTE = 5;

/**
 * @param {object} deps
 * @param {ReturnType<typeof import('../config.js').loadConfig>} deps.config
 * @param {any} deps.log
 * @param {string} deps.dataDir
 * @param {ReturnType<typeof import('../auth/index.js').createAuth>} deps.auth
 * @param {{load: () => Promise<any>}} deps.tlsManager
 * @param {ReturnType<typeof import('./connections.js').createConnections>} deps.connections
 * @param {ReturnType<typeof import('./methods.js').createMethodRegistry>} deps.methods
 * @param {{listenHost: string, primary: string, ips: string[], dns: string[], source: string}} deps.network
 * @param {() => boolean} [deps.getDegraded]
 * @param {() => string} [deps.getDshVersion]
 */
export function createGateway(deps) {
  const { config, log, dataDir, auth, tlsManager, connections, methods, network } = deps;
  const version = PLUGIN_VERSION;
  const getDegraded = deps.getDegraded ?? (() => false);
  const getDshVersion = deps.getDshVersion ?? (() => 'unknown');

  /** @type {import('node:http').Server|null} */
  let server = null;
  /** @type {any} */
  let material = null;
  let listening = false;
  let actualPort = null;
  let boundHost = null;
  let startedAt = null;
  /** @type {Error|null} */
  let lastError = null;
  /** @type {ReturnType<typeof setInterval>|null} */
  let pairingTimer = null;

  /** @type {Map<string, {at: number, result: unknown}>} */
  const idempotency = new Map();
  /** @type {Map<string, number[]>} */
  const pairAttempts = new Map();

  function listenUrl() {
    if (!actualPort) return null;
    const scheme = material && material.secure ? 'https' : 'http';
    return `${scheme}://${formatHost(boundHost ?? '127.0.0.1')}:${actualPort}`;
  }

  function pairingFilePath() {
    return path.join(dataDir, 'pairing.json');
  }

  function pairHost() {
    if (!boundHost || boundHost === '0.0.0.0') return network.primary;
    return boundHost;
  }

  /**
   * Pairing payload exposed to the settings panel (owner browser only).
   * @returns {object}
   */
  function pairingPayload() {
    const snapshot = auth.pairingSnapshot();
    if (!snapshot.open) return { open: false };
    const pairContent = buildPairContent({
      host: pairHost(),
      port: actualPort ?? config.port,
      spkiSha256: material?.spkiSha256 ?? null,
      nonce: snapshot.nonce,
      code: snapshot.code,
      expiresAt: snapshot.expiresAt,
    });
    const qrSvg = qrSvgFor(pairContent, { sizePx: 240 });
    return {
      open: true,
      code: snapshot.code,
      nonce: snapshot.nonce,
      expiresAt: snapshot.expiresAt,
      remainingMs: snapshot.remainingMs,
      host: pairHost(),
      port: actualPort ?? config.port,
      spkiSha256: material?.spkiSha256 ?? null,
      secure: Boolean(material?.secure),
      pairContent,
      qrSvg,
      qrDataUri: svgDataUri(qrSvg),
      manualMode: config.pairConfirm === 'manual',
    };
  }

  /**
   * Rotate/open the pairing window and mirror it to `pairing.json` for local
   * desktop tooling (`test/dev-client.mjs`).
   * @returns {ReturnType<typeof auth.openPairing>}
   */
  function openPairingWindow() {
    const snapshot = auth.openPairing();
    writePairingFile(snapshot);
    return snapshot;
  }

  /** @param {ReturnType<typeof auth.pairingSnapshot>} snapshot */
  function writePairingFile(snapshot) {
    if (!listening) return;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      if (!snapshot.open) {
        fs.rmSync(pairingFilePath(), { force: true });
        return;
      }
      const pairContent = buildPairContent({
        host: pairHost(),
        port: actualPort ?? config.port,
        spkiSha256: material?.spkiSha256 ?? null,
        nonce: snapshot.nonce,
        code: snapshot.code,
        expiresAt: snapshot.expiresAt,
      });
      const qrSvg = qrSvgFor(pairContent, { sizePx: 240 });
      const payload = {
        v: 1,
        host: pairHost(),
        port: actualPort,
        spkiSha256: material?.spkiSha256 ?? null,
        secure: Boolean(material?.secure),
        nonce: snapshot.nonce,
        code: snapshot.code,
        expiresAt: snapshot.expiresAt,
        pairContent,
        qrSvg,
        qrDataUri: svgDataUri(qrSvg),
      };
      fs.writeFileSync(pairingFilePath(), JSON.stringify(payload, null, 2), { mode: 0o600 });
      try {
        fs.chmodSync(pairingFilePath(), 0o600);
      } catch {
        // Windows ignores POSIX modes.
      }
    } catch (error) {
      log.warn('dsh-remote: could not write pairing.json (%s)', String(error && error.message));
    }
  }

  function removePairingFile() {
    try {
      fs.rmSync(pairingFilePath(), { force: true });
    } catch {
      // ignore
    }
  }

  // ── lifecycle ──────────────────────────────────────────────────────────────

  /** @returns {Promise<() => Promise<void>>} */
  async function start() {
    if (listening) return dispose;
    try {
      material = await tlsManager.load();
      const handler = (request, response) => {
        handleHttp(request, response).catch((error) => {
          lastError = error instanceof Error ? error : new Error(String(error));
          log.error('dsh-remote: unhandled HTTP error: %s', lastError.message);
          try {
            if (!response.headersSent) sendJson(response, 500, { v: 1, e: toWireError(error) });
            else response.destroy();
          } catch {
            response.destroy();
          }
        });
      };
      server = material.secure
        ? https.createServer(
            { key: material.key, cert: material.cert, minVersion: 'TLSv1.2' },
            handler,
          )
        : http.createServer(handler);
      server.on('upgrade', handleUpgrade);
      server.on('clientError', (error, socket) => {
        log.warn('dsh-remote: TLS/HTTP client error: %s', String(error && error.message));
        try {
          if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
          else socket.destroy();
        } catch {
          // ignore
        }
      });
      const listenOn = (listenHost) =>
        new Promise((resolve, reject) => {
          const onError = (error) => {
            server?.off('listening', onListening);
            reject(error);
          };
          const onListening = () => {
            server?.off('error', onError);
            resolve(undefined);
          };
          server.once('error', onError);
          server.once('listening', onListening);
          server.listen({ port: config.port, host: listenHost });
        });
      try {
        await listenOn(network.listenHost);
      } catch (error) {
        // A laptop may enumerate a LAN address that is not currently assignable
        // (VPN/interface flaps). Fall back to loopback so the gateway/panel still
        // come up instead of the whole feature failing.
        if (config.listenHost === 'auto' && /** @type {any} */ (error)?.code === 'EADDRNOTAVAIL') {
          log.warn(
            'dsh-remote: cannot bind %s (%s); falling back to 127.0.0.1 (use adb reverse / Tailscale)',
            network.listenHost,
            String(error && error.message),
          );
          await listenOn('127.0.0.1');
        } else {
          throw error;
        }
      }
      const address = server.address();
      actualPort = typeof address === 'object' && address ? address.port : config.port;
      boundHost = typeof address === 'object' && address ? address.address : network.listenHost;
      startedAt = Date.now();
      listening = true;
      openPairingWindow();
      pairingTimer = setInterval(() => {
        if (!listening) return;
        const snapshot = auth.pairingSnapshot();
        if (snapshot.open) writePairingFile(snapshot);
        else if (config.pairConfirm === 'auto') openPairingWindow();
        else writePairingFile({ open: false });
      }, 5_000);
      pairingTimer.unref?.();
      log.info(
        'dsh-remote: /v1 gateway listening on %s (TLS %s, fp %s)',
        listenUrl(),
        material.source,
        material.spkiSha256 ? material.spkiSha256.slice(0, 12) : 'n/a',
      );
      return dispose;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      const detail = lastError.message;
      await cleanupServer();
      if (lastError && /** @type {any} */ (lastError).code === 'EADDRINUSE') {
        throw new Error(
          `dsh-remote: port ${config.port} is already in use on ${network.listenHost}. ` +
            'Stop the conflicting program or change the port in the plugin config (the pairing payload embeds the port).',
        );
      }
      throw new Error(`dsh-remote: gateway failed to start: ${detail}`);
    }
  }

  async function cleanupServer() {
    listening = false;
    if (pairingTimer) {
      clearInterval(pairingTimer);
      pairingTimer = null;
    }
    const current = server;
    server = null;
    if (!current) return;
    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve(undefined);
      };
      const timer = setTimeout(finish, 2_000);
      timer.unref?.();
      try {
        current.close(() => {
          clearTimeout(timer);
          finish();
        });
      } catch {
        clearTimeout(timer);
        finish();
      }
    });
  }

  async function dispose() {
    listening = false;
    connections.dispose();
    removePairingFile();
    await cleanupServer();
  }

  // ── HTTP routes ────────────────────────────────────────────────────────────

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  async function handleHttp(request, response) {
    const scheme = material && material.secure ? 'https' : 'http';
    const host = request.headers.host ?? 'localhost';
    /** @type {URL} */
    let url;
    try {
      url = new URL(request.url ?? '/', `${scheme}://${host}`);
    } catch {
      sendJson(response, 400, { v: 1, e: { code: 'INVALID_ARGUMENT', msg: 'invalid request URL' } });
      return;
    }
    setCommonHeaders(response);

    if (request.method === 'GET' && url.pathname === '/v1/health') {
      sendJson(response, 200, health());
      return;
    }
    if (request.method === 'POST' && url.pathname === '/v1/pair') {
      await handlePair(request, response);
      return;
    }
    if (request.method === 'GET' && url.pathname === '/v1/pair/status') {
      handlePairStatus(url, response);
      return;
    }
    if (url.pathname === '/v1/ws') {
      sendJson(response, HTTP_STATUS.VERSION_UNSUPPORTED, {
        v: 1,
        e: { code: 'VERSION_UNSUPPORTED', msg: 'WebSocket upgrade required on /v1/ws', retryable: false },
      });
      return;
    }
    sendJson(response, HTTP_STATUS.NOT_FOUND, { v: 1, e: { code: 'NOT_FOUND', msg: 'unknown endpoint' } });
  }

  /** @returns {object} */
  function health() {
    return {
      proto: PROTO,
      server: {
        name: 'dsh-remote',
        version,
        dshVersion: getDshVersion(),
        hostName: safeHostname(),
      },
      tls: { sha256: material?.spkiSha256 ?? null },
      pairingOpen: auth.pairingSnapshot().open === true,
      insecure: material ? material.secure !== true : false,
      degraded: getDegraded() === true,
      serverTime: Date.now(),
    };
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  async function handlePair(request, response) {
    const ip = request.socket.remoteAddress ?? 'unknown';
    if (!allowPairAttempt(ip)) {
      sendJson(response, HTTP_STATUS.RATE_LIMITED, {
        v: 1,
        e: { code: 'RATE_LIMITED', msg: 'too many pair attempts; wait a minute', retryable: true },
      });
      return;
    }
    /** @type {any} */
    let body;
    try {
      body = await readJsonBody(request);
    } catch (error) {
      sendJson(response, error instanceof Error && error.code === 'TOO_LARGE' ? HTTP_STATUS.TOO_LARGE : HTTP_STATUS.INVALID_ARGUMENT, {
        v: 1,
        e: toWireError(error),
      });
      return;
    }
    if (body && body.v !== undefined && body.v !== 1) {
      sendJson(response, HTTP_STATUS.VERSION_UNSUPPORTED, {
        v: 1,
        e: { code: 'VERSION_UNSUPPORTED', msg: `unsupported proto ${String(body.v)}`, retryable: false },
      });
      return;
    }
    try {
      const result = await auth.pair(body, { ip });
      if (result.state === 'pending') {
        sendJson(response, 202, {
          v: 1,
          pairingId: result.pairingId,
          state: 'pending',
          pollAfterMs: result.pollAfterMs,
          expiresInMs: result.expiresInMs,
        });
        return;
      }
      sendJson(response, 200, {
        v: 1,
        state: 'approved',
        deviceId: result.deviceId,
        role: result.role,
        serverTime: Date.now(),
      });
    } catch (error) {
      const reason = /** @type {any} */ (error)?.pairingReason;
      if (reason === 'closed' || reason === 'expired' || reason === 'mismatch' || reason === 'attempts' || reason === 'revoked') {
        sendJson(response, HTTP_STATUS.UNAUTHENTICATED, {
          v: 1,
          e: {
            code: 'UNAUTHENTICATED',
            msg: 'pairing rejected',
            retryable: reason === 'mismatch',
            details: { reason },
          },
        });
        return;
      }
      const message = String((error && error.message) || error);
      if (/device limit reached/i.test(message)) {
        sendJson(response, HTTP_STATUS.FORBIDDEN, {
          v: 1,
          e: { code: 'FORBIDDEN', msg: message, retryable: false, details: { reason: 'device_limit' } },
        });
        return;
      }
      sendJson(response, HTTP_STATUS.INVALID_ARGUMENT, {
        v: 1,
        e: { code: 'INVALID_ARGUMENT', msg: message, retryable: false },
      });
    }
  }

  /**
   * @param {URL} url
   * @param {import('node:http').ServerResponse} response
   */
  function handlePairStatus(url, response) {
    const pairingId = url.searchParams.get('pairingId') ?? '';
    const state = auth.pairingStatus(pairingId);
    if (!state || state.state === 'unknown') {
      sendJson(response, HTTP_STATUS.NOT_FOUND, {
        v: 1,
        e: { code: 'NOT_FOUND', msg: 'unknown pairing id', retryable: false },
      });
      return;
    }
    sendJson(response, 200, {
      v: 1,
      state: state.state,
      deviceId: state.deviceId,
      role: state.role,
      serverTime: Date.now(),
    });
  }

  /**
   * @param {string} ip
   * @returns {boolean}
   */
  function allowPairAttempt(ip) {
    const now = Date.now();
    const window = (pairAttempts.get(ip) ?? []).filter((at) => now - at < 60_000);
    if (window.length >= PAIR_ATTEMPTS_PER_MINUTE) {
      pairAttempts.set(ip, window);
      return false;
    }
    window.push(now);
    pairAttempts.set(ip, window);
    if (pairAttempts.size > 256) {
      for (const [key, value] of pairAttempts) {
        if (value.every((at) => now - at >= 60_000)) pairAttempts.delete(key);
      }
    }
    return true;
  }

  // ── WebSocket upgrade + dispatch ───────────────────────────────────────────

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:net').Socket} socket
   * @param {Buffer} head
   */
  function handleUpgrade(request, socket, head) {
    const validation = validateHandshake(request);
    if (!validation.ok) {
      try {
        socket.write(`HTTP/1.1 ${validation.status} ${validation.message}\r\nConnection: close\r\n\r\n`);
        socket.destroy();
      } catch {
        // ignore
      }
      return;
    }
    const pathname = new URL(request.url ?? '/', 'https://localhost').pathname;
    if (pathname !== '/v1/ws') {
      try {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
      } catch {
        // ignore
      }
      return;
    }
    try {
      socket.write(`${handshakeResponse(validation.key).join('\r\n')}\r\n\r\n`);
    } catch {
      socket.destroy();
      return;
    }
    const connection = connections.attach({
      socket,
      remoteAddress: socket.remoteAddress ?? null,
      handlers: buildHandlers(),
      onClosed: () => {},
    });
    const challenge = auth.issueChallenge();
    connection.challengeNonce = challenge.nonce;
    connection.sendObject({ v: 1, t: 'challenge', nonce: challenge.nonce, serverTime: challenge.serverTime });
    connection.startAuthDeadline(AUTH_DEADLINE_MS);
    socket.on('data', (chunk) => connection.handleData(chunk));
    socket.on('error', (error) => {
      log.warn('dsh-remote: ws socket error: %s', String(error && error.message));
      connection.close(CLOSE_CODE.GOING_AWAY, 'socket error');
    });
    socket.on('close', () => connection.close(CLOSE_CODE.NORMAL, 'socket closed'));
    if (head && head.length > 0) connection.handleData(head);
  }

  /** @returns {object} */
  function buildHandlers() {
    return {
      onAuth(connection, message) {
        const result = auth.authenticate({
          nonce: connection.challengeNonce,
          deviceId: message.deviceId,
          sig: message.sig,
        });
        connection.challengeNonce = null;
        if (!result.ok) {
          log.warn('dsh-remote: WS auth rejected (%s) from %s', result.reason, connection.remoteAddress);
          connection.close(CLOSE_CODE.UNAUTHENTICATED, 'authentication failed');
          return;
        }
        connections.register(connection, result.device);
        connection.sendObject({
          v: 1,
          t: 'ready',
          device: {
            id: result.device.id,
            name: result.device.name,
            role: result.device.role,
            actions: auth.actionsFor(result.device),
          },
          server: {
            version,
            dshVersion: getDshVersion(),
            proto: PROTO,
            caps: [...CAPS],
            minor: 1,
          },
          time: Date.now(),
          limits: {
            maxStreams: config.maxStreamsPerDevice,
            maxFrameBytes: MAX_FRAME_BYTES,
            reqPerMinute: 120,
          },
        });
      },
      onRequest(connection, message) {
        void dispatchRequest(connection, message);
      },
      onOpen(connection, message) {
        void dispatchOpen(connection, message);
      },
      onCancel(connection, message) {
        if (typeof message.sid === 'string' && connection.unsubscribe(message.sid)) {
          connection.sendEnd(message.sid, 'cancelled');
        }
      },
    };
  }

  /**
   * @param {import('./connections.js').Connection} connection
   * @param {any} message
   */
  async function dispatchRequest(connection, message) {
    const id = typeof message.id === 'string' && message.id ? message.id : null;
    const method = typeof message.m === 'string' ? message.m : '';
    const params = message.p && typeof message.p === 'object' ? message.p : {};
    if (!id) {
      connection.close(CLOSE_CODE.PROTOCOL, 'req frame requires a string id');
      return;
    }
    /** @param {object} payload */
    const reply = (payload) => connection.sendObject({ v: 1, t: 'res', id, ...payload });
    try {
      if (!connection.allowRequest()) {
        reply({ ok: false, e: { code: 'RATE_LIMITED', msg: 'request rate exceeded', retryable: true } });
        return;
      }
      const definition = methods.resolve(method);
      if (!definition) throw rpcError('NOT_FOUND', `unknown method ${method}`);
      if (!definition.handler) throw rpcError('INVALID_ARGUMENT', `${method} is a stream method; use an open frame`);
      if (!can(connection.device?.role, definition.action)) {
        throw rpcError('FORBIDDEN', `requires role action ${definition.action}`, {
          details: { requiredAction: definition.action },
        });
      }
      const requestId = typeof params.requestId === 'string' && params.requestId ? params.requestId : null;
      const cacheKey = requestId ? `${connection.device.id}\u0000${requestId}` : null;
      if (cacheKey) {
        const cached = idempotency.get(cacheKey);
        if (cached && Date.now() - cached.at < IDEMPOTENCY_TTL_MS) {
          reply({ ok: true, r: cached.result });
          return;
        }
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(new Error('request timeout')), REQUEST_TIMEOUT_MS);
      timeout.unref?.();
      try {
        const result = await definition.handler(params, { connection, signal: controller.signal });
        if (cacheKey) {
          idempotency.set(cacheKey, { at: Date.now(), result });
          if (idempotency.size > IDEMPOTENCY_MAX) {
            const oldest = idempotency.keys().next();
            if (!oldest.done) idempotency.delete(oldest.value);
          }
        }
        reply({ ok: true, r: result });
      } finally {
        clearTimeout(timeout);
      }
    } catch (error) {
      const wire = toWireError(error);
      log.warn('dsh-remote: method %s failed: %s (%s)', method, wire.msg, wire.code);
      reply({ ok: false, e: wire });
    }
  }

  /**
   * @param {import('./connections.js').Connection} connection
   * @param {any} message
   */
  async function dispatchOpen(connection, message) {
    const sid = typeof message.sid === 'string' ? message.sid : '';
    const method = typeof message.m === 'string' ? message.m : '';
    const params = message.p && typeof message.p === 'object' ? message.p : {};
    if (!sid) {
      connection.close(CLOSE_CODE.PROTOCOL, 'open frame requires a string sid');
      return;
    }
    try {
      const definition = methods.resolve(method);
      if (!definition || !definition.open) {
        connection.sendStreamError(sid, { code: 'NOT_FOUND', msg: `unknown stream method ${method}`, retryable: false });
        return;
      }
      if (!can(connection.device?.role, definition.action)) {
        connection.sendStreamError(sid, {
          code: 'FORBIDDEN',
          msg: `requires role action ${definition.action}`,
          retryable: false,
          details: { requiredAction: definition.action },
        });
        return;
      }
      if (connection.subscriptions.has(sid)) {
        connection.sendStreamError(sid, {
          code: 'CONFLICT',
          msg: 'stream id already open on this connection',
          retryable: false,
          details: { reason: 'duplicate_stream' },
        });
        return;
      }
      if (connection.subscriptions.size >= config.maxStreamsPerDevice) {
        connection.sendStreamError(sid, { code: 'RATE_LIMITED', msg: 'too many open streams', retryable: false });
        return;
      }
      const controller = new AbortController();
      let subscribed = false;
      /**
       * @param {() => void} [dispose]
       * @returns {boolean}
       */
      const subscribe = (dispose = () => {}) => {
        const ok = connection.subscribe(sid, null, {
          dispose: () => {
            controller.abort(new Error('stream closed'));
            try {
              dispose();
            } catch {
              // ignore
            }
          },
        });
        if (ok) subscribed = true;
        return ok;
      };
      try {
        const result = await definition.open(params, {
          connection,
          sid,
          signal: controller.signal,
          subscribe,
          send: (frame) => connection.sendObject(frame),
        });
        if (!subscribed && result && typeof result.dispose === 'function') {
          const handle = /** @type {{dispose: () => void}} */ (result);
          subscribe(() => handle.dispose());
        }
        if (!subscribed) {
          connection.sendStreamError(sid, {
            code: 'INTERNAL',
            msg: 'stream handler did not subscribe',
            retryable: false,
          });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          connection.sendStreamError(sid, toWireError(error));
        }
        connection.unsubscribe(sid);
      }
    } catch (error) {
      connection.sendStreamError(sid, toWireError(error));
    }
  }

  // ── panel surface ──────────────────────────────────────────────────────────

  /**
   * @returns {object} gateway state for the owner-only settings panel.
   */
  function snapshot() {
    return {
      enabled: true,
      listening,
      listenUrl: listenUrl(),
      host: boundHost ?? network.listenHost,
      port: actualPort ?? config.port,
      spkiSha256: material?.spkiSha256 ?? null,
      tlsMode: material?.mode ?? config.tls.mode,
      tlsSource: material?.source ?? null,
      tlsNotAfter: material?.notAfter ?? null,
      insecure: material ? material.secure !== true : config.tls.mode === 'off',
      degraded: getDegraded() === true,
      dshVersion: getDshVersion(),
      version,
      startedAt,
      lastError: lastError ? String(lastError.message) : null,
      onlineDevices: connections.onlineDeviceIds().size,
      pairing: pairingPayload(),
    };
  }

  return {
    start,
    dispose,
    snapshot,
    health,
    openPairing: openPairingWindow,
    pairingPayload,
    listenUrl,
    isListening: () => listening,
  };
}

// ── helpers ──────────────────────────────────────────────────────────────────

/** @param {Buffer|string} value */
function sendJson(response, status, body) {
  const payload = Buffer.from(JSON.stringify(body));
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(payload.length),
  });
  response.end(payload);
}

/** @param {import('node:http').ServerResponse} response */
function setCommonHeaders(response) {
  response.setHeader('cache-control', 'no-store');
  response.setHeader('x-content-type-options', 'nosniff');
  response.setHeader('referrer-policy', 'no-referrer');
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<any>}
 */
async function readJsonBody(request) {
  /** @type {Buffer[]} */
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      const error = rpcError('TOO_LARGE', 'request body exceeds 1 MiB');
      throw Object.assign(error, { code: 'TOO_LARGE' });
    }
    chunks.push(Buffer.from(chunk));
  }
  if (total === 0) throw rpcError('INVALID_ARGUMENT', 'empty request body');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw rpcError('INVALID_ARGUMENT', 'invalid JSON body');
  }
}

/** @returns {string} */
function safeHostname() {
  try {
    return os.hostname() || 'localhost';
  } catch {
    return 'localhost';
  }
}

/**
 * Build the `dshremote://pair?...` payload embedded in QR codes and manual entry.
 * @param {{host: string, port: number, spkiSha256: string|null, nonce: string, code: string, expiresAt: number}} input
 * @returns {string}
 */
export function buildPairContent(input) {
  const params = new URLSearchParams({
    v: '1',
    host: input.host,
    port: String(input.port),
    fp: input.spkiSha256 ?? '',
    nonce: input.nonce,
    code: input.code,
    exp: String(Math.floor(input.expiresAt / 1000)),
  });
  return `dshremote://pair?${params.toString()}`;
}

/**
 * @param {string} host
 * @returns {string}
 */
function formatHost(host) {
  return host.includes(':') ? `[${host}]` : host;
}
