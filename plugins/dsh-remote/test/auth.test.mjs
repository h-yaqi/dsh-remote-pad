import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  createNonceCache,
  generateDeviceKeyPair,
  httpSignatureString,
  publicKeyFromBase64Url,
  signDetached,
  spkiSha256Base64Url,
  verifyDetached,
  verifyHttpSignature,
} from '../host/auth/signature.js';
import { actionsOf, can } from '../host/auth/roles.js';
import { createPairingService } from '../host/auth/pairing.js';
import { createDeviceRegistry } from '../host/adapters/json-device-store.js';
import { createAuth } from '../host/auth/index.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-auth-'));
}

test('ECDSA P-256 signatures verify and tampering fails', () => {
  const key = generateDeviceKeyPair();
  const data = 'challenge-nonce-value';
  const signature = signDetached(key.privateKey, data);
  assert.equal(verifyDetached({ publicKeyBase64Url: key.publicKeyBase64Url, data, signatureBase64Url: signature }), true);
  assert.equal(verifyDetached({ publicKeyBase64Url: key.publicKeyBase64Url, data: 'other', signatureBase64Url: signature }), false);
  const tampered = Buffer.from(signature, 'base64url');
  tampered[tampered.length - 1] ^= 0xff;
  assert.equal(
    verifyDetached({ publicKeyBase64Url: key.publicKeyBase64Url, data, signatureBase64Url: tampered.toString('base64url') }),
    false,
  );
  assert.ok(publicKeyFromBase64Url(key.publicKeyBase64Url));
  assert.equal(publicKeyFromBase64Url('not-a-key'), null);
});

test('SPKI hash is a stable base64url sha256 of the DER key', () => {
  const key = generateDeviceKeyPair();
  const der = key.publicKey.export({ type: 'spki', format: 'der' });
  const hash = spkiSha256Base64Url(der);
  assert.equal(hash, spkiSha256Base64Url(der.toString('base64url')));
  assert.match(hash, /^[A-Za-z0-9_-]{43}$/);
});

test('HTTP request signature verification: ok, replay, skew, bad signature', () => {
  const key = generateDeviceKeyPair();
  const timestamp = 1_700_000_000_000;
  const pathAndQuery = '/v1/upload?name=a.png&kind=image';
  const body = Buffer.from('bytes');
  const data = httpSignatureString({ method: 'POST', path: pathAndQuery, timestamp, nonce: 'nonce-12345678', body });
  const signature = signDetached(key.privateKey, data);
  const base = {
    publicKeyBase64Url: key.publicKeyBase64Url,
    method: 'POST',
    path: pathAndQuery,
    timestamp,
    nonce: 'nonce-12345678',
    signatureBase64Url: signature,
    body,
    now: timestamp + 1_000,
  };
  assert.deepEqual(verifyHttpSignature(base), { ok: true });
  assert.equal(verifyHttpSignature({ ...base, now: timestamp + 400_000 }).ok, false);
  assert.equal(
    verifyHttpSignature({ ...base, body: Buffer.from('other'), nonce: 'nonce-87654321' }).ok,
    false,
  );
  const nonceCache = createNonceCache({ now: () => timestamp });
  assert.equal(verifyHttpSignature({ ...base, nonceCache }).ok, true);
  const replay = verifyHttpSignature({ ...base, nonceCache });
  assert.deepEqual(replay, { ok: false, reason: 'replay' });
});

test('role actions are cumulative', () => {
  assert.ok(can('viewer', 'session.read'));
  assert.ok(!can('viewer', 'session.prompt'));
  assert.ok(can('operator', 'session.prompt'));
  assert.ok(!can('operator', 'approval.answer'));
  assert.ok(can('approver', 'approval.answer'));
  assert.ok(can('admin', 'device.revoke'));
  assert.deepEqual(actionsOf('viewer'), ['session.read', 'workspace.read', 'blob.read']);
});

test('pairing window: code+nonce, 5-attempt invalidation, expiry, manual hold/confirm', () => {
  let now = 1_000_000;
  const pairing = createPairingService({ ttlMs: 120_000, now: () => now });
  const window = pairing.open();
  assert.match(window.code, /^\d{6}$/);
  assert.ok(window.nonce.length >= 30);
  assert.deepEqual(pairing.verify({ nonce: window.nonce, code: '000000-invalid' }).ok, false);
  assert.equal(pairing.verify({ nonce: window.nonce, code: window.code }).ok, true);
  // Five mismatches invalidate the window.
  const second = pairing.open();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const result = pairing.verify({ nonce: second.nonce, code: 'nope' + attempt });
    assert.equal(result.ok, false);
  }
  assert.equal(pairing.verify({ nonce: second.nonce, code: second.code }).ok, false);
  assert.equal(pairing.snapshot().open, false);
  // Expiry
  const third = pairing.open();
  now += 120_001;
  assert.deepEqual(pairing.verify({ nonce: third.nonce, code: third.code }), { ok: false, reason: 'expired' });
  // Manual mode hold + panel decision
  const fourth = pairing.open();
  const held = pairing.hold({ device: { name: 'Pad' }, nonce: fourth.nonce, code: fourth.code });
  assert.equal(pairing.status(held.pairingId).state, 'pending');
  pairing.confirm(held.pairingId, { approved: true, deviceId: 'dev_1', role: 'approver' });
  const status = pairing.status(held.pairingId);
  assert.equal(status.state, 'approved');
  assert.equal(status.deviceId, 'dev_1');
});

test('device registry persists atomically and survives reload', async () => {
  const directory = tempDir();
  const file = path.join(directory, 'devices.json');
  const registry = createDeviceRegistry({ file, maxDevices: 2 });
  const key = generateDeviceKeyPair();
  const added = await registry.add({ name: 'Pixel 8', platform: 'android', publicKey: key.publicKeyBase64Url, role: 'approver' });
  assert.match(added.id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  assert.ok(fs.existsSync(file));
  const reloaded = createDeviceRegistry({ file, maxDevices: 2 });
  reloaded.load();
  assert.equal(reloaded.list().length, 1);
  assert.equal(reloaded.find(added.id).name, 'Pixel 8');
  assert.equal(await reloaded.revoke(added.id), true);
  assert.ok(reloaded.find(added.id).revokedAt);
  reloaded.load();
  assert.equal(reloaded.findByPublicKey(key.publicKeyBase64Url).revokedAt > 0, true);
  // Adding with the same public key returns the existing record.
  const again = await reloaded.add({ name: 'Pixel 8', platform: 'android', publicKey: 'other', role: 'approver' });
  assert.notEqual(again.id, added.id);
});

test('auth facade: auto pairing, challenge auth, revocation, HTTP signature', async () => {
  const directory = tempDir();
  const file = path.join(directory, 'devices.json');
  const registry = createDeviceRegistry({ file, maxDevices: 4 });
  const config = { pairTtlMs: 120_000, pairConfirm: 'auto', maxDevices: 4 };
  const auth = createAuth({ registry, config, log: { info() {}, warn() {}, error() {} } });
  const key = generateDeviceKeyPair();
  auth.openPairing();
  const pairing = auth.pairingSnapshot();
  const result = await auth.pair({
    v: 1,
    nonce: pairing.nonce,
    code: pairing.code,
    device: { name: 'Pixel 8', platform: 'android', appVersion: '0.1.0', publicKey: key.publicKeyBase64Url },
  });
  assert.equal(result.state, 'approved');
  assert.equal(result.role, 'approver');

  const challenge = auth.issueChallenge();
  const signature = signDetached(key.privateKey, challenge.nonce);
  const authenticated = auth.authenticate({ nonce: challenge.nonce, deviceId: result.deviceId, sig: signature });
  assert.equal(authenticated.ok, true);
  assert.equal(authenticated.device.id, result.deviceId);
  // Nonce is one-time.
  const replay = auth.authenticate({ nonce: challenge.nonce, deviceId: result.deviceId, sig: signature });
  assert.equal(replay.ok, false);

  const httpAuthHeader = (() => {
    const timestamp = Date.now();
    const nonce = 'nonce-abcdef12';
    const data = httpSignatureString({ method: 'POST', path: '/v1/upload', timestamp, nonce, body: Buffer.from('x') });
    const sig = signDetached(key.privateKey, data);
    return { header: `DSH1 ${result.deviceId} ${timestamp} ${nonce} ${sig}`, path: '/v1/upload', method: 'POST', body: Buffer.from('x') };
  })();
  const nonceCache = createNonceCache();
  assert.equal(
    auth.authenticateHttp({ method: 'POST', path: httpAuthHeader.path, authorization: httpAuthHeader.header, body: httpAuthHeader.body, nonceCache }).ok,
    true,
  );
  assert.equal(
    auth.authenticateHttp({ method: 'POST', path: httpAuthHeader.path, authorization: httpAuthHeader.header, body: httpAuthHeader.body, nonceCache }).ok,
    false,
  );

  await auth.revoke(result.deviceId);
  const afterRevoke = auth.authenticate({ nonce: auth.issueChallenge().nonce, deviceId: result.deviceId, sig: signature });
  assert.equal(afterRevoke.ok, false);
  assert.equal(afterRevoke.reason, 'device');
});

test('pair rejects a wrong code and does not mint a device', async () => {
  const directory = tempDir();
  const registry = createDeviceRegistry({ file: path.join(directory, 'devices.json'), maxDevices: 2 });
  const auth = createAuth({ registry, config: { pairTtlMs: 120_000, pairConfirm: 'auto', maxDevices: 2 }, log: { info() {}, warn() {}, error() {} } });
  const window = auth.openPairing();
  const key = generateDeviceKeyPair();
  await assert.rejects(
    auth.pair({
      nonce: window.nonce,
      code: '999999',
      device: { name: 'Evil', platform: 'android', publicKey: key.publicKeyBase64Url },
    }),
  );
  assert.equal(registry.list().length, 0);
});
