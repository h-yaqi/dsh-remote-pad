import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { X509Certificate, createHash } from 'node:crypto';

import { createSelfSignedCertificate } from '../host/adapters/x509.js';
import { createTlsManager } from '../host/adapters/tls.js';
import { spkiSha256Base64Url } from '../host/auth/signature.js';

const log = { info() {}, warn() {}, error() {} };

test('generated certificate is a valid P-256 self-signed cert with the expected SANs', () => {
  const material = createSelfSignedCertificate({
    dnsNames: ['localhost'],
    ipAddresses: ['127.0.0.1', '192.168.3.30'],
    commonName: 'dsh-remote',
  });
  const certificate = new X509Certificate(material.certificatePem);
  assert.equal(certificate.subject, 'CN=dsh-remote');
  assert.match(certificate.subjectAltName, /DNS:localhost/);
  assert.match(certificate.subjectAltName, /IP Address:127\.0\.0\.1/);
  assert.match(certificate.subjectAltName, /IP Address:192\.168\.3\.30/);
  assert.equal(certificate.verify(certificate.publicKey), true);
  const spki = certificate.publicKey.export({ type: 'spki', format: 'der' });
  assert.equal(spkiSha256Base64Url(spki), material.spkiSha256);
  assert.ok(Date.parse(certificate.validTo) > Date.now() + 365 * 24 * 60 * 60 * 1000);
});

test('self-signed certificate completes a TLS handshake and pins by SPKI', async () => {
  const material = createSelfSignedCertificate({ dnsNames: ['localhost'], ipAddresses: ['127.0.0.1'] });
  const server = tls.createServer({ key: material.privateKeyPem, cert: material.certificatePem }, (socket) => socket.end('ok'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  try {
    const result = await new Promise((resolve, reject) => {
      const socket = tls.connect({ host: '127.0.0.1', port, rejectUnauthorized: false }, () => {
        const peer = socket.getPeerCertificate();
        const parsed = new X509Certificate(peer.raw);
        const spki = parsed.publicKey.export({ type: 'spki', format: 'der' });
        resolve({ pinned: createHash('sha256').update(spki).digest('base64url') });
        socket.end();
      });
      socket.on('error', reject);
    });
    assert.equal(result.pinned, material.spkiSha256);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('TLS manager generates once and reuses stored material', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-tls-'));
  const manager = createTlsManager({
    dataDir,
    tls: { mode: 'auto' },
    sans: { ips: ['127.0.0.1'], dns: ['localhost'] },
    log,
  });
  const first = await manager.load();
  assert.equal(first.secure, true);
  assert.match(first.source, /openssl|internal/);
  assert.ok(fs.existsSync(first.certFile));
  assert.ok(fs.existsSync(first.keyFile));
  assert.match(first.certificatePem ?? first.cert, /BEGIN CERTIFICATE/);
  const second = await manager.load();
  assert.equal(second.source, 'reused');
  assert.equal(second.spkiSha256, first.spkiSha256);
  const certificate = new X509Certificate(first.cert);
  assert.match(certificate.subjectAltName, /IP Address:127\.0\.0\.1/);
});
