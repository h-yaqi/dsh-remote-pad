/**
 * Minimal secure HTTP + WebSocket client used by the fake-Pad dev client and the
 * protocol E2E test.
 *
 * Verifies the desktop certificate by SPKI SHA-256 pinning (the same value the
 * App stores during pairing) instead of trusting a CA store, and speaks the
 * server side of the `/v1` wire (masked client frames, JSON text frames).
 */

import https from 'node:https';
import { X509Certificate, createHash, randomBytes } from 'node:crypto';
import {
  CLOSE_CODE,
  OPCODE,
  createFrameDecoder,
  encodeClose,
  encodeFrame,
  encodePong,
  encodeText,
  parseClose,
} from '../host/gateway/ws-codec.js';

/**
 * @param {import('node:tls').TLSSocket} socket
 * @returns {string} base64url SPKI SHA-256
 */
export function spkiSha256OfSocket(socket) {
  const certificate = socket.getPeerCertificate();
  if (!certificate || !certificate.raw) throw new Error('no peer certificate');
  const parsed = new X509Certificate(certificate.raw);
  return createHash('sha256').update(parsed.publicKey.export({ type: 'spki', format: 'der' })).digest('base64url');
}

/**
 * @param {object} options
 * @param {string} options.host
 * @param {number} options.port
 * @param {string} [options.method]
 * @param {string} options.path
 * @param {string|Buffer|object} [options.body]
 * @param {Record<string, string>} [options.headers]
 * @param {string|null} [options.pinnedSpki] expected SPKI sha256 (base64url)
 * @param {number} [options.timeoutMs]
 * @returns {Promise<{status: number, headers: object, body: string, json: any|null, spkiSha256: string}>}
 */
export function httpsRequest(options) {
  const body = options.body === undefined ? null : typeof options.body === 'string' || Buffer.isBuffer(options.body)
    ? options.body
    : JSON.stringify(options.body);
  const headers = { ...(options.headers ?? {}) };
  if (body !== null) headers['content-length'] = String(Buffer.byteLength(body));
  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        host: options.host,
        port: options.port,
        method: options.method ?? 'GET',
        path: options.path,
        headers,
        rejectUnauthorized: false,
        agent: false,
        timeout: options.timeoutMs ?? 10_000,
      },
      (response) => {
        /** @type {Buffer[]} */
        const chunks = [];
        response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          let spkiSha256;
          try {
            spkiSha256 = spkiSha256OfSocket(/** @type {any} */ (response.socket));
          } catch (error) {
            reject(error);
            return;
          }
          if (options.pinnedSpki && spkiSha256 !== options.pinnedSpki) {
            reject(new Error(`TLS pin mismatch: expected ${options.pinnedSpki}, got ${spkiSha256}`));
            return;
          }
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text, json, spkiSha256 });
        });
      },
    );
    request.on('error', reject);
    request.on('timeout', () => {
      request.destroy(new Error('https request timed out'));
    });
    if (body !== null) request.write(body);
    request.end();
  });
}

export class SecureWebSocketClient {
  /**
   * @param {{host: string, port: number, pinnedSpki?: string|null, timeoutMs?: number}} options
   */
  constructor(options) {
    this.host = options.host;
    this.port = options.port;
    this.pinnedSpki = options.pinnedSpki ?? null;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    /** @type {import('node:tls').TLSSocket|null} */
    this.socket = null;
    /** @type {any[]} */
    this.frames = [];
    /** @type {Array<{predicate: Function, resolve: Function, reject: Function, timer: any}>} */
    this.waiters = [];
    /** @type {Record<string, Function[]>} */
    this.listeners = {};
    this.closed = false;
    /** @type {{code: number, reason: string}|null} */
    this.closeInfo = null;
    this.spkiSha256 = null;
    this.decoder = createFrameDecoder({
      requireMasked: false,
      onFrame: (frame) => this.handleFrame(frame),
      onError: (error) => this.fail(error),
    });
  }

  /** @return {Promise<{spkiSha256: string}>} */
  connect() {
    const key = randomBytes(16).toString('base64');
    return new Promise((resolve, reject) => {
      const request = https.request({
        host: this.host,
        port: this.port,
        method: 'GET',
        path: '/v1/ws',
        headers: {
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-version': '13',
          'sec-websocket-key': key,
        },
        rejectUnauthorized: false,
        agent: false,
        timeout: this.timeoutMs,
      });
      request.on('upgrade', (response, socket, head) => {
        try {
          this.spkiSha256 = spkiSha256OfSocket(socket);
          if (this.pinnedSpki && this.spkiSha256 !== this.pinnedSpki) {
            socket.destroy();
            reject(new Error(`TLS pin mismatch: expected ${this.pinnedSpki}, got ${this.spkiSha256}`));
            return;
          }
          if (String(response.headers['sec-websocket-accept'] ?? '') === '') {
            socket.destroy();
            reject(new Error('missing Sec-WebSocket-Accept'));
            return;
          }
        } catch (error) {
          socket.destroy();
          reject(error);
          return;
        }
        this.socket = socket;
        socket.on('data', (chunk) => this.decoder.push(chunk));
        if (head && head.length > 0) this.decoder.push(head);
        socket.on('error', (error) => this.fail(error));
        socket.on('close', () => {
          this.closed = true;
          this.emit('close', this.closeInfo);
        });
        resolve({ spkiSha256: this.spkiSha256 });
      });
      request.on('error', reject);
      request.on('timeout', () => request.destroy(new Error('websocket upgrade timed out')));
      request.end();
    });
  }

  /** @param {{opcode: number, payload: Buffer}} frame */
  handleFrame(frame) {
    if (frame.opcode === OPCODE.PING) {
      this.write(encodeFrame(OPCODE.PONG, frame.payload, { mask: true }));
      return;
    }
    if (frame.opcode === OPCODE.PONG) return;
    if (frame.opcode === OPCODE.CLOSE) {
      this.closeInfo = parseClose(frame.payload);
      this.socket?.end();
      return;
    }
    if (frame.opcode !== OPCODE.TEXT) return;
    /** @type {any} */
    let message;
    try {
      message = JSON.parse(frame.payload.toString('utf8'));
    } catch {
      return;
    }
    this.frames.push(message);
    this.emit('message', message);
    this.settleWaiters();
  }

  settleWaiters() {
    for (const waiter of [...this.waiters]) {
      const found = this.frames.find(waiter.predicate);
      if (!found) continue;
      clearTimeout(waiter.timer);
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
      waiter.resolve(found);
    }
  }

  /**
   * @param {(message: any) => boolean} predicate
   * @param {number} [timeoutMs]
   * @returns {Promise<any>}
   */
  waitFor(predicate, timeoutMs = this.timeoutMs) {
    const existing = this.frames.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((entry) => entry.resolve !== resolve);
        reject(new Error('timed out waiting for a frame; received ' + JSON.stringify(this.frames.slice(-5))));
      }, timeoutMs);
      timer.unref?.();
      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  /** @param {Buffer} buffer */
  write(buffer) {
    if (this.closed || !this.socket || this.socket.destroyed) return false;
    try {
      this.socket.write(buffer);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * @param {object} value
   * @returns {boolean}
   */
  send(value) {
    return this.write(encodeFrame(OPCODE.TEXT, JSON.stringify(value), { mask: true }));
  }

  /** @param {number} code @param {string} reason */
  close(code = CLOSE_CODE.NORMAL, reason = '') {
    this.write(
      encodeFrame(
        OPCODE.CLOSE,
        (() => {
          const bytes = Buffer.from(String(reason).slice(0, 123), 'utf8');
          const body = Buffer.alloc(2 + bytes.length);
          body.writeUInt16BE(code, 0);
          bytes.copy(body, 2);
          return body;
        })(),
        { mask: true },
      ),
    );
    this.socket?.end();
  }

  /**
   * Send a unary request and await its response.
   * @param {string} method
   * @param {object} [params]
   * @param {number} [timeoutMs]
   * @returns {Promise<any>}
   */
  async request(method, params = {}, timeoutMs) {
    const id = `c_${randomBytes(6).toString('hex')}`;
    this.send({ v: 1, t: 'req', id, m: method, p: params });
    return this.waitFor((message) => message.t === 'res' && message.id === id, timeoutMs);
  }

  /**
   * @param {string} event
   * @param {Function} listener
   */
  on(event, listener) {
    (this.listeners[event] ??= []).push(listener);
  }

  /**
   * @param {string} event
   * @param {any} payload
   */
  emit(event, payload) {
    for (const listener of this.listeners[event] ?? []) {
      try {
        listener(payload);
      } catch {
        // listeners are diagnostics
      }
    }
  }

  /** @param {Error} error */
  fail(error) {
    this.emit('error', error);
    this.socket?.destroy();
  }
}
