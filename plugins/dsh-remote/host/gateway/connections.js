/**
 * Connection registry and per-connection state:
 * - RFC 6455 frame plumbing over one accepted TLS socket;
 * - challenge -> auth handshake state (unauthenticated connections may only send `auth`);
 * - per-connection event sequence, session subscriptions, request rate bucket;
 * - heartbeat (server Ping every 20 s, 4408 after 60 s of silence);
 * - single connection per device (a new connection replaces the old one with 4409).
 */

import {
  CLOSE_CODE,
  MAX_FRAME_BYTES,
  OPCODE,
  WebSocketProtocolError,
  createFrameDecoder,
  encodeClose,
  encodePing,
  encodePong,
  encodeText,
  parseClose,
} from './ws-codec.js';

const TRANSIENT_BUFFER_LIMIT = 512 * 1024;

export class Connection {
  /**
   * @param {object} options
   * @param {import('node:tls').TLSSocket} options.socket
   * @param {string|null} options.remoteAddress
   * @param {number} options.id
   * @param {object} options.handlers
   * @param {{warn: Function, info: Function, error: Function}} options.log
   * @param {object} options.limits
   * @param {() => number} options.now
   * @param {(connection: Connection) => void} options.onClosed
   */
  constructor(options) {
    this.socket = options.socket;
    this.remoteAddress = options.remoteAddress;
    this.id = options.id;
    this.handlers = options.handlers;
    this.log = options.log;
    this.now = options.now;
    this.onClosed = options.onClosed;
    this.limits = options.limits;

    this.device = null;
    this.authenticated = false;
    this.closed = false;
    this.closedAt = null;
    /** One-time WS challenge nonce bound to this connection (auth frame carries only the signature). */
    this.challengeNonce = null;
    /** @type {Map<string, {sessionId: string, sinceSeq: number|null, dispose: () => void}>} */
    this.subscriptions = new Map();
    this.evtSeq = 0;
    this.lastActivity = this.now();
    this.requestBucket = { tokens: this.limits.reqPerMinute, lastRefill: this.now() };
    this.authTimer = null;
    this.heartbeatTimer = null;
    /** @type {ReturnType<typeof setInterval>|null} */
    this.decoder = createFrameDecoder({
      maxPayload: this.limits.maxFrameBytes,
      requireMasked: true,
      onFrame: (frame) => this.handleFrame(frame),
      onError: (error) => this.fail(error),
    });
  }

  /** @param {object} device */
  markAuthenticated(device) {
    this.device = device;
    this.authenticated = true;
    this.lastActivity = this.now();
    if (this.authTimer) {
      clearTimeout(this.authTimer);
      this.authTimer = null;
    }
    this.startHeartbeat();
  }

  startAuthDeadline(ms) {
    if (this.authTimer) clearTimeout(this.authTimer);
    this.authTimer = setTimeout(() => {
      if (!this.authenticated) this.close(CLOSE_CODE.UNAUTHENTICATED, 'auth timeout');
    }, ms);
    this.authTimer.unref?.();
  }

  startHeartbeat() {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      if (this.closed) return;
      if (this.now() - this.lastActivity > this.limits.idleTimeoutMs) {
        this.close(CLOSE_CODE.HEARTBEAT_TIMEOUT, 'heartbeat timeout');
        return;
      }
      this.sendRaw(encodePing());
    }, this.limits.heartbeatMs);
    this.heartbeatTimer.unref?.();
  }

  /**
   * @param {Buffer} chunk
   */
  handleData(chunk) {
    this.lastActivity = this.now();
    this.decoder.push(chunk);
  }

  /**
   * @param {{opcode: number, payload: Buffer}} frame
   */
  handleFrame(frame) {
    this.lastActivity = this.now();
    if (frame.opcode === OPCODE.PING) {
      this.sendRaw(encodePong(frame.payload));
      return;
    }
    if (frame.opcode === OPCODE.PONG) return;
    if (frame.opcode === OPCODE.CLOSE) {
      const { code } = parseClose(frame.payload);
      this.close(code || CLOSE_CODE.NORMAL, 'peer close');
      return;
    }
    if (frame.opcode === OPCODE.BINARY) {
      this.close(CLOSE_CODE.UNSUPPORTED_DATA, 'binary frames are not supported');
      return;
    }
    if (frame.opcode !== OPCODE.TEXT) {
      this.close(CLOSE_CODE.PROTOCOL_ERROR, `unexpected opcode ${frame.opcode}`);
      return;
    }
    /** @type {any} */
    let message;
    try {
      message = JSON.parse(frame.payload.toString('utf8'));
    } catch {
      this.close(CLOSE_CODE.PROTOCOL, 'invalid JSON frame');
      return;
    }
    if (!message || typeof message !== 'object' || message.v !== 1) {
      this.close(CLOSE_CODE.PROTOCOL, 'frame is not proto v1');
      return;
    }
    if (!this.authenticated) {
      if (message.t === 'auth') {
        try {
          this.handlers.onAuth(this, message);
        } catch (error) {
          this.fail(error);
        }
        return;
      }
      this.close(CLOSE_CODE.UNAUTHENTICATED, 'authenticate first');
      return;
    }
    switch (message.t) {
      case 'req':
        this.handlers.onRequest(this, message);
        return;
      case 'open':
        this.handlers.onOpen(this, message);
        return;
      case 'cancel':
        this.handlers.onCancel(this, message);
        return;
      case 'ping':
        this.sendObject({ v: 1, t: 'pong', ts: message.ts ?? this.now() });
        return;
      case 'auth':
        // Same connection may not re-authenticate.
        this.close(CLOSE_CODE.PROTOCOL, 'connection already authenticated');
        return;
      default:
        this.close(CLOSE_CODE.PROTOCOL, `unknown frame type ${String(message.t)}`);
    }
  }

  /** @param {WebSocketProtocolError|unknown} error */
  fail(error) {
    const closeCode = error instanceof WebSocketProtocolError ? error.closeCode : CLOSE_CODE.INTERNAL;
    this.close(closeCode, error instanceof Error ? error.message : 'protocol error');
  }

  /**
   * @param {Buffer} buffer
   * @returns {boolean} whether the bytes were queued
   */
  sendRaw(buffer) {
    const socket = this.socket;
    if (this.closed || socket.destroyed || socket.writableEnded) return false;
    try {
      socket.write(buffer);
      return true;
    } catch (error) {
      this.log.warn('dsh-remote: ws write failed (%s)', String(error && error.message));
      this.close(CLOSE_CODE.INTERNAL, 'write failed');
      return false;
    }
  }

  /**
   * @param {object} value
   * @param {{transient?: boolean}} [options]
   * @returns {boolean}
   */
  sendObject(value, options = {}) {
    if (options.transient && this.socket.writableLength > TRANSIENT_BUFFER_LIMIT) return false;
    return this.sendRaw(encodeText(value));
  }

  /**
   * @param {string} ev
   * @param {object} data
   * @returns {number}
   */
  sendEvent(ev, data) {
    this.evtSeq += 1;
    this.sendObject({ v: 1, t: 'evt', seq: this.evtSeq, ev, d: data });
    return this.evtSeq;
  }

  /**
   * @param {string} sid
   * @param {object} data
   * @param {number} [seq]
   */
  sendItem(sid, data, seq) {
    const frame = { v: 1, t: 'item', sid, d: data };
    if (seq !== undefined && seq !== null) frame.seq = seq;
    return this.sendObject(frame, { transient: data?.kind === 'delta' });
  }

  /**
   * @param {string} sid
   * @param {object} data
   */
  sendSnapshot(sid, data) {
    return this.sendObject({ v: 1, t: 'snapshot', sid, d: data });
  }

  /**
   * @param {string} sid
   * @param {string} reason
   */
  sendEnd(sid, reason) {
    this.sendObject({ v: 1, t: 'end', sid, reason });
  }

  /**
   * @param {string} sid
   * @param {object} error
   */
  sendStreamError(sid, error) {
    this.sendObject({ v: 1, t: 'error', sid, e: error });
  }

  /**
   * @param {string} sid
   * @param {string} sinceSeq
   * @param {{dispose: () => void}} handle
   * @returns {boolean}
   */
  subscribe(sid, sinceSeq, handle) {
    if (this.subscriptions.has(sid)) return false;
    if (this.subscriptions.size >= this.limits.maxStreamsPerDevice) return false;
    this.subscriptions.set(sid, { sessionId: sid, sinceSeq, dispose: handle.dispose });
    return true;
  }

  /**
   * @param {string} sid
   * @returns {boolean}
   */
  unsubscribe(sid) {
    const subscription = this.subscriptions.get(sid);
    if (!subscription) return false;
    this.subscriptions.delete(sid);
    try {
      subscription.dispose();
    } catch {
      // subscription teardown must never throw
    }
    return true;
  }

  /** @returns {string[]} */
  subscribedSessions() {
    return [...this.subscriptions.keys()];
  }

  /**
   * Token-bucket request rate limit (default 120/min).
   * @returns {boolean}
   */
  allowRequest() {
    const now = this.now();
    const bucket = this.requestBucket;
    const elapsed = now - bucket.lastRefill;
    if (elapsed > 0) {
      bucket.tokens = Math.min(this.limits.reqPerMinute, bucket.tokens + (elapsed / 60_000) * this.limits.reqPerMinute);
      bucket.lastRefill = now;
    }
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  /**
   * @param {number} code
   * @param {string} reason
   */
  close(code = CLOSE_CODE.NORMAL, reason = '') {
    if (this.closed) return;
    this.closed = true;
    this.closedAt = this.now();
    if (this.authTimer) {
      clearTimeout(this.authTimer);
      this.authTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const sid of [...this.subscriptions.keys()]) this.unsubscribe(sid);
    if (!this.socket.destroyed && !this.socket.writableEnded) {
      try {
        this.socket.write(encodeClose(code, reason));
      } catch {
        // ignore
      }
      try {
        this.socket.end();
      } catch {
        // ignore
      }
    }
    // Destroy shortly after the close frame so a stalled peer cannot wedge shutdown.
    const timer = setTimeout(() => {
      if (!this.socket.destroyed) this.socket.destroy();
    }, 1_000);
    timer.unref?.();
    try {
      this.onClosed?.(this);
    } catch (error) {
      this.log.warn('dsh-remote: connection cleanup failed (%s)', String(error && error.message));
    }
  }
}

/**
 * @param {object} options
 * @param {{warn: Function, info: Function, error: Function}} options.log
 * @param {number} [options.heartbeatMs]
 * @param {number} [options.idleTimeoutMs]
 * @param {number} [options.maxFrameBytes]
 * @param {number} [options.maxStreamsPerDevice]
 * @param {number} [options.reqPerMinute]
 * @param {() => number} [options.now]
 */
export function createConnections(options) {
  const log = options.log;
  const now = options.now ?? Date.now;
  const limits = {
    heartbeatMs: options.heartbeatMs ?? 20_000,
    idleTimeoutMs: options.idleTimeoutMs ?? 60_000,
    maxFrameBytes: options.maxFrameBytes ?? MAX_FRAME_BYTES,
    maxStreamsPerDevice: options.maxStreamsPerDevice ?? 4,
    reqPerMinute: options.reqPerMinute ?? 120,
  };
  /** @type {Map<string, Connection>} */
  const byDevice = new Map();
  /** @type {Set<Connection>} */
  const all = new Set();
  let nextId = 1;

  /**
   * @param {{socket: import('node:tls').TLSSocket, remoteAddress?: string|null, handlers: object}} attachOptions
   * @returns {Connection}
   */
  function attach(attachOptions) {
    /** @type {Connection} */
    let connection;
    connection = new Connection({
      socket: attachOptions.socket,
      remoteAddress: attachOptions.remoteAddress ?? null,
      id: nextId++,
      handlers: attachOptions.handlers,
      log,
      limits,
      now,
      onClosed: (closed) => {
        all.delete(closed);
        if (closed.device && byDevice.get(closed.device.id) === closed) byDevice.delete(closed.device.id);
        attachOptions.onClosed?.(closed);
      },
    });
    all.add(connection);
    return connection;
  }

  /**
   * Register the authenticated connection, replacing any previous one for the
   * same device (old connection gets 4409).
   * @param {Connection} connection
   * @param {object} device
   */
  function register(connection, device) {
    connection.markAuthenticated(device);
    const previous = byDevice.get(device.id);
    byDevice.set(device.id, connection);
    if (previous && previous !== connection && !previous.closed) {
      previous.close(CLOSE_CODE.REPLACED, 'device reconnected elsewhere');
    }
  }

  /** @param {string} deviceId */
  function connectionFor(deviceId) {
    return byDevice.get(deviceId);
  }

  /** @returns {Connection[]} */
  function authenticated() {
    return [...all].filter((connection) => connection.authenticated && !connection.closed);
  }

  /** @returns {Set<string>} */
  function onlineDeviceIds() {
    return new Set(authenticated().map((connection) => connection.device.id));
  }

  /** @returns {number} */
  function onlineApproverCount() {
    return authenticated().filter((connection) => connection.device?.role === 'approver' || connection.device?.role === 'admin')
      .length;
  }

  /**
   * @param {string} ev
   * @param {object} data
   * @param {(connection: Connection) => boolean} [predicate]
   */
  function broadcastEvent(ev, data, predicate) {
    let delivered = 0;
    for (const connection of authenticated()) {
      if (predicate && !predicate(connection)) continue;
      connection.sendEvent(ev, data);
      delivered += 1;
    }
    return delivered;
  }

  /**
   * @param {string} sessionId
   * @returns {Connection[]}
   */
  function subscribersOf(sessionId) {
    return authenticated().filter((connection) => connection.subscriptions.has(sessionId));
  }

  /**
   * @param {number} code
   * @param {string} reason
   */
  function closeAll(code = CLOSE_CODE.GOING_AWAY, reason = 'server shutting down') {
    for (const connection of [...all]) connection.close(code, reason);
  }

  function dispose() {
    closeAll(CLOSE_CODE.GOING_AWAY, 'plugin disposed');
    all.clear();
    byDevice.clear();
  }

  return {
    attach,
    register,
    connectionFor,
    authenticated,
    onlineDeviceIds,
    onlineApproverCount,
    broadcastEvent,
    subscribersOf,
    closeAll,
    dispose,
    size: () => all.size,
  };
}
