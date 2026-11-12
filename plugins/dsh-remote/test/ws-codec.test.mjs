import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CLOSE_CODE,
  MAX_FRAME_BYTES,
  OPCODE,
  WebSocketProtocolError,
  acceptKey,
  createFrameDecoder,
  encodeClose,
  encodeFrame,
  encodePing,
  encodeText,
  parseClose,
  validateHandshake,
} from '../host/gateway/ws-codec.js';

function collect(options = {}) {
  const frames = [];
  const errors = [];
  const decoder = createFrameDecoder({
    ...options,
    onFrame: (frame) => frames.push(frame),
    onError: (error) => errors.push(error),
  });
  return { decoder, frames, errors };
}

test('handshake accept key matches the RFC 6455 example', () => {
  assert.equal(acceptKey('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
});

test('validateHandshake accepts a well-formed upgrade and rejects garbage', () => {
  const good = validateHandshake({
    headers: {
      upgrade: 'websocket',
      connection: 'Upgrade',
      'sec-websocket-version': '13',
      'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
    },
  });
  assert.equal(good.ok, true);
  const missingKey = validateHandshake({
    headers: { upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-version': '13' },
  });
  assert.equal(missingKey.ok, false);
  assert.equal(missingKey.status, 400);
  const wrongVersion = validateHandshake({
    headers: { upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-version': '8', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' },
  });
  assert.equal(wrongVersion.ok, false);
  assert.equal(wrongVersion.status, 426);
});

test('masked client text frame decodes and unmasked client frame is rejected', () => {
  const masked = collect();
  masked.decoder.push(encodeFrame(OPCODE.TEXT, JSON.stringify({ v: 1, t: 'ping' }), { mask: true }));
  assert.equal(masked.errors.length, 0);
  assert.equal(masked.frames.length, 1);
  assert.equal(masked.frames[0].payload.toString('utf8'), '{"v":1,"t":"ping"}');

  const unmasked = collect();
  unmasked.decoder.push(encodeFrame(OPCODE.TEXT, 'x'));
  assert.equal(unmasked.frames.length, 0);
  assert.equal(unmasked.errors.length, 1);
  assert.equal(unmasked.errors[0].closeCode, CLOSE_CODE.PROTOCOL_ERROR);
});

test('decoder survives split TCP chunks and multiple frames per chunk', () => {
  const { decoder, frames, errors } = collect();
  const bytes = Buffer.concat([
    encodeFrame(OPCODE.TEXT, 'one', { mask: true }),
    encodeFrame(OPCODE.TEXT, 'two', { mask: true }),
    encodeFrame(OPCODE.TEXT, 'three', { mask: true }),
  ]);
  for (let offset = 0; offset < bytes.length; offset += 3) {
    decoder.push(bytes.subarray(offset, offset + 3));
  }
  assert.equal(errors.length, 0);
  assert.deepEqual(frames.map((frame) => frame.payload.toString()), ['one', 'two', 'three']);
});

test('large (600 KiB) masked frame decodes under the 1 MiB cap', () => {
  const { decoder, frames, errors } = collect();
  const payload = Buffer.alloc(600 * 1024, 0x61);
  const frame = encodeFrame(OPCODE.TEXT, payload, { mask: true });
  for (let offset = 0; offset < frame.length; offset += 64 * 1024) {
    decoder.push(frame.subarray(offset, offset + 64 * 1024));
  }
  assert.equal(errors.length, 0);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].payload.length, payload.length);
});

test('declared payload above the cap fails with close code 1009 before allocating', () => {
  const { decoder, errors } = collect();
  const oversized = Buffer.alloc(2 * 1024 * 1024);
  const header = Buffer.alloc(14);
  header[0] = 0x81;
  header[1] = 0x80 | 127;
  header.writeBigUInt64BE(BigInt(oversized.length), 2);
  header.set([1, 2, 3, 4], 10);
  decoder.push(header);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].closeCode, CLOSE_CODE.TOO_BIG);
});

test('fragmented frames are rejected (protocol never fragments)', () => {
  const { decoder, errors } = collect();
  // FIN=0, opcode=text, masked, length 1, mask key 1..4, payload 'a'
  decoder.push(Buffer.from([0x01, 0x81, 1, 2, 3, 4, 0x61]));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].closeCode, CLOSE_CODE.UNSUPPORTED_DATA);
});

test('control frames: ping, pong and close round-trip', () => {
  // Server-side decoder is configured for unmasked frames here; masked client
  // frames are covered by the dedicated test above.
  const { decoder, frames } = collect({ requireMasked: false });
  decoder.push(encodePing());
  decoder.push(encodeFrame(OPCODE.PONG, Buffer.from('p')));
  decoder.push(encodeClose(4401, 'nope'));
  assert.equal(frames.length, 3);
  assert.equal(frames[0].opcode, OPCODE.PING);
  assert.equal(frames[1].opcode, OPCODE.PONG);
  assert.deepEqual(parseClose(frames[2].payload), { code: 4401, reason: 'nope' });
});

test('oversized control frame is a protocol error', () => {
  const { decoder, errors } = collect();
  // FIN=1 opcode=9 (ping), masked, length 126 (control frames must be <=125)
  decoder.push(Buffer.from([0x89, 0x80 | 126, 0, 125, 1, 2, 3, 4]));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].closeCode, CLOSE_CODE.PROTOCOL_ERROR);
});

test('encoder refuses a control payload above 125 bytes', () => {
  assert.throws(() => encodeFrame(OPCODE.CLOSE, Buffer.alloc(200)), WebSocketProtocolError);
  // encodeClose truncates the reason so the close frame itself stays legal.
  assert.ok(encodeClose(1000, 'x'.repeat(200)).length <= 130);
});

test('encodeText serializes objects and keeps the frame under the cap', () => {
  const frame = encodeText({ v: 1, t: 'evt', ev: 'notice', d: { level: 'info', text: 'hi' } });
  assert.equal(frame[0], 0x80 | OPCODE.TEXT);
  assert.ok(frame.length < MAX_FRAME_BYTES);
});
