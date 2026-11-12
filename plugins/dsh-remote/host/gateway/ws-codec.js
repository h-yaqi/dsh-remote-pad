/**
 * Minimal RFC 6455 server-side WebSocket codec (no dependencies).
 *
 * Scope is deliberately small because only this protocol rides the socket:
 * - handshake key/accept computation;
 * - single-frame messages only (FIN=1, no fragmentation, no extensions);
 * - client-to-server frames MUST be masked, server frames are never masked;
 * - text/binary/close/ping/pong opcodes, control frames <= 125 bytes;
 * - payload cap (default 1 MiB) and incremental parsing.
 *
 * The same encoder is reused by the fake-Pad dev client (masked variant), so the
 * codec tests exercise exactly the bytes used on the wire.
 */

import { createHash } from 'node:crypto';

export const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
export const MAX_FRAME_BYTES = 1024 * 1024;

export const OPCODE = Object.freeze({
  CONTINUATION: 0x0,
  TEXT: 0x1,
  BINARY: 0x2,
  CLOSE: 0x8,
  PING: 0x9,
  PONG: 0xa,
});

export const CLOSE_CODE = Object.freeze({
  NORMAL: 1000,
  GOING_AWAY: 1001,
  PROTOCOL_ERROR: 1002,
  UNSUPPORTED_DATA: 1003,
  INVALID_PAYLOAD: 1007,
  POLICY_VIOLATION: 1008,
  TOO_BIG: 1009,
  INTERNAL: 1011,
  UNAUTHENTICATED: 4401,
  HEARTBEAT_TIMEOUT: 4408,
  REPLACED: 4409,
  RATE_LIMITED: 4429,
  PROTOCOL: 4001,
});

export class WebSocketProtocolError extends Error {
  /**
   * @param {number} closeCode
   * @param {string} message
   */
  constructor(closeCode, message) {
    super(message);
    this.name = 'WebSocketProtocolError';
    this.closeCode = closeCode;
  }
}

/**
 * @param {string} key base64 `Sec-WebSocket-Key`
 * @returns {string}
 */
export function acceptKey(key) {
  return createHash('sha1').update(String(key) + WS_GUID).digest('base64');
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {boolean}
 */
export function isWebSocketUpgrade(request) {
  const upgrade = String(request.headers.upgrade ?? '').toLowerCase();
  const connection = String(request.headers.connection ?? '').toLowerCase();
  return upgrade === 'websocket' && connection.includes('upgrade');
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {{ok: true, key: string} | {ok: false, status: number, message: string}}
 */
export function validateHandshake(request) {
  if (!isWebSocketUpgrade(request)) return { ok: false, status: 400, message: 'not a websocket upgrade' };
  if (String(request.headers['sec-websocket-version'] ?? '') !== '13') {
    return { ok: false, status: 426, message: 'unsupported websocket version' };
  }
  const key = request.headers['sec-websocket-key'];
  if (typeof key !== 'string' || Buffer.from(key, 'base64').length !== 16) {
    return { ok: false, status: 400, message: 'missing Sec-WebSocket-Key' };
  }
  return { ok: true, key };
}

/**
 * @param {string} key
 * @param {{protocol?: string}} [options]
 * @returns {string[]} raw response header lines (without terminating CRLF)
 */
export function handshakeResponse(key, options = {}) {
  const lines = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${acceptKey(key)}`,
  ];
  if (options.protocol) lines.push(`Sec-WebSocket-Protocol: ${options.protocol}`);
  return lines;
}

/**
 * Encode one frame.
 * @param {number} opcode
 * @param {Buffer|string} payload
 * @param {{mask?: boolean}} [options]
 * @returns {Buffer}
 */
export function encodeFrame(opcode, payload, options = {}) {
  const body = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : Buffer.from(payload);
  const mask = options.mask === true;
  if (opcode >= 0x8 && body.length > 125) throw new WebSocketProtocolError(CLOSE_CODE.PROTOCOL_ERROR, 'control frame too long');
  if (body.length > MAX_FRAME_BYTES) throw new WebSocketProtocolError(CLOSE_CODE.TOO_BIG, 'frame too large');
  /** @type {Buffer[]} */
  const parts = [];
  parts.push(Buffer.from([0x80 | (opcode & 0x0f)]));
  const maskBit = mask ? 0x80 : 0;
  if (body.length < 126) {
    parts.push(Buffer.from([maskBit | body.length]));
  } else if (body.length < 0x1_0000) {
    const header = Buffer.from([maskBit | 126, 0, 0]);
    header.writeUInt16BE(body.length, 1);
    parts.push(header);
  } else {
    const header = Buffer.alloc(9);
    header[0] = maskBit | 127;
    header.writeBigUInt64BE(BigInt(body.length), 1);
    parts.push(header);
  }
  if (mask) {
    const maskKey = Buffer.from([1, 2, 3, 4]);
    parts.push(maskKey);
    const masked = Buffer.alloc(body.length);
    for (let index = 0; index < body.length; index += 1) masked[index] = body[index] ^ maskKey[index & 3];
    parts.push(masked);
  } else {
    parts.push(body);
  }
  return Buffer.concat(parts);
}

/**
 * @param {unknown} value
 * @returns {Buffer}
 */
export function encodeText(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return encodeFrame(OPCODE.TEXT, text);
}

/**
 * @param {number} [code]
 * @param {string} [reason]
 * @returns {Buffer}
 */
export function encodeClose(code = CLOSE_CODE.NORMAL, reason = '') {
  const reasonBytes = Buffer.from(String(reason).slice(0, 123), 'utf8');
  const body = Buffer.alloc(2 + reasonBytes.length);
  body.writeUInt16BE(code, 0);
  reasonBytes.copy(body, 2);
  return encodeFrame(OPCODE.CLOSE, body);
}

/** @returns {Buffer} */
export function encodePing() {
  return encodeFrame(OPCODE.PING, Buffer.alloc(0));
}

/** @returns {Buffer} */
export function encodePong(payload = Buffer.alloc(0)) {
  return encodeFrame(OPCODE.PONG, payload);
}

/**
 * Parse a close frame payload into `{code, reason}`.
 * @param {Buffer} payload
 * @returns {{code: number, reason: string}}
 */
export function parseClose(payload) {
  if (!payload || payload.length < 2) return { code: CLOSE_CODE.NORMAL, reason: '' };
  return { code: payload.readUInt16BE(0), reason: payload.subarray(2).toString('utf8') };
}

/**
 * Incremental frame decoder.
 *
 * `requireMasked` is true for servers (client frames must be masked) and false
 * for the dev client (server frames are unmasked). Fragmentation is rejected
 * because this protocol never sends it.
 *
 * @param {object} options
 * @param {(frame: {opcode: number, payload: Buffer}) => void} options.onFrame
 * @param {(error: WebSocketProtocolError) => void} [options.onError]
 * @param {number} [options.maxPayload]
 * @param {boolean} [options.requireMasked]
 */
export function createFrameDecoder(options) {
  const maxPayload = options.maxPayload ?? MAX_FRAME_BYTES;
  const requireMasked = options.requireMasked !== false;
  /** @type {Buffer} */
  let pending = Buffer.alloc(0);
  let failed = false;

  function fail(closeCode, message) {
    if (failed) return;
    failed = true;
    if (options.onError) options.onError(new WebSocketProtocolError(closeCode, message));
  }

  /**
   * @param {Buffer} chunk
   */
  function push(chunk) {
    if (failed) return;
    pending = pending.length === 0 ? Buffer.from(chunk) : Buffer.concat([pending, chunk]);
    let offset = 0;
    while (pending.length - offset >= 2) {
      const first = pending[offset];
      const second = pending[offset + 1];
      const fin = (first & 0x80) !== 0;
      const rsv = first & 0x70;
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      let cursor = offset + 2;

      if (rsv !== 0) return fail(CLOSE_CODE.PROTOCOL_ERROR, 'reserved bits set (extensions unsupported)');
      if (requireMasked && !masked) return fail(CLOSE_CODE.PROTOCOL_ERROR, 'client frame is not masked');
      if (opcode >= 0x8) {
        if (!fin) return fail(CLOSE_CODE.PROTOCOL_ERROR, 'fragmented control frame');
        if (length > 125) return fail(CLOSE_CODE.PROTOCOL_ERROR, 'control frame too long');
      } else if (!fin || opcode === OPCODE.CONTINUATION) {
        return fail(CLOSE_CODE.UNSUPPORTED_DATA, 'fragmented messages are not supported');
      }
      if (length === 126) {
        if (pending.length - cursor < 2) break;
        length = pending.readUInt16BE(cursor);
        cursor += 2;
      } else if (length === 127) {
        if (pending.length - cursor < 8) break;
        const big = pending.readBigUInt64BE(cursor);
        cursor += 8;
        if (big > BigInt(maxPayload)) return fail(CLOSE_CODE.TOO_BIG, 'frame exceeds the payload cap');
        length = Number(big);
      }
      if (length > maxPayload) return fail(CLOSE_CODE.TOO_BIG, 'frame exceeds the payload cap');
      let maskKey = null;
      if (masked) {
        if (pending.length - cursor < 4) break;
        maskKey = pending.subarray(cursor, cursor + 4);
        cursor += 4;
      }
      if (pending.length - cursor < length) break;
      const raw = pending.subarray(cursor, cursor + length);
      cursor += length;
      let payload = raw;
      if (maskKey) {
        payload = Buffer.alloc(length);
        for (let index = 0; index < length; index += 1) payload[index] = raw[index] ^ maskKey[index & 3];
      }
      if (opcode > 0x2 && opcode !== 0x8 && opcode !== 0x9 && opcode !== 0xa) {
        return fail(CLOSE_CODE.PROTOCOL_ERROR, `unknown opcode 0x${opcode.toString(16)}`);
      }
      offset = cursor;
      try {
        options.onFrame({ opcode, payload });
      } catch {
        return fail(CLOSE_CODE.INTERNAL, 'frame handler threw');
      }
    }
    pending = offset === 0 ? pending : pending.subarray(offset);
  }

  return { push, get failed() { return failed; } };
}
