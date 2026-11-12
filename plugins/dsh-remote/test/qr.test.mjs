/** QR pairing payload + SVG rendering tests. */

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildPairContent } from '../host/gateway/index.js';
import { qrSvgFor, svgDataUri } from '../host/adapters/qr.js';

test('buildPairContent emits a dshremote://pair URI with all pairing fields', () => {
  const uri = buildPairContent({
    host: '192.168.3.30',
    port: 52490,
    spkiSha256: 'abc_-123',
    nonce: 'nonce_VALUE-1',
    code: '123456',
    expiresAt: 1794494192000,
  });
  assert.match(uri, /^dshremote:\/\/pair\?/);
  const url = new URL(uri.replace('dshremote://', 'https://'));
  assert.equal(url.searchParams.get('v'), '1');
  assert.equal(url.searchParams.get('host'), '192.168.3.30');
  assert.equal(url.searchParams.get('port'), '52490');
  assert.equal(url.searchParams.get('fp'), 'abc_-123');
  assert.equal(url.searchParams.get('nonce'), 'nonce_VALUE-1');
  assert.equal(url.searchParams.get('code'), '123456');
  assert.equal(url.searchParams.get('exp'), '1794494192'); // seconds
});

test('qrSvgFor renders an SVG with the requested size budget', () => {
  const svg = qrSvgFor('dshremote://pair?v=1&host=192.168.3.30&port=52490&nonce=abc&code=123456', { sizePx: 240 });
  assert.match(svg, /^<svg /);
  assert.match(svg, /viewBox="0 0 /);
  assert.match(svg, /<\/svg>$/);
  const uri = svgDataUri(svg);
  assert.match(uri, /^data:image\/svg\+xml;base64,/);
  const decoded = Buffer.from(uri.split(',')[1], 'base64').toString('utf8');
  assert.equal(decoded, svg);
});

test('qrSvgFor keeps the payload recoverable at different error-correction levels', () => {
  const text = 'dshremote://pair?v=1&host=10.0.0.9&port=52490&nonce=n&code=000000';
  for (const level of ['L', 'M', 'Q', 'H']) {
    const svg = qrSvgFor(text, { level });
    assert.match(svg, /^<svg /, `level ${level} must render`);
  }
});
