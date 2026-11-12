#!/usr/bin/env node
/**
 * Fake Android Pad client for a live E2E against the real desktop plugin
 * (docs/03 §10 flow): health -> pair -> WS auth -> session.list -> session.open
 * -> optional prompt / approval answer, printing every frame.
 *
 * Usage:
 *   node test/dev-client.mjs [--host 192.168.3.30] [--port 52490]
 *        [--spki <base64url>] [--code 482913] [--nonce <24B b64url>]
 *        [--pairing-file <path>] [--session ses_…] [--prompt "text"]
 *        [--listen-ms 5000] [--answer-approval allow|deny] [--no-open]
 *
 * When --code/--nonce are omitted, the secret is read from the local
 * `pairing.json` the plugin mirrors under `$DSH_HOME/dsh-remote/` (see GAPS.md),
 * so the desktop operator does not have to copy it by hand.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { generateDeviceKeyPair, signDetached } from '../host/auth/signature.js';
import { httpsRequest, SecureWebSocketClient } from './ws-client.mjs';

function parseArgs(argv) {
  /** @type {Record<string, string|boolean>} */
  const args = {};
  const takesValue = new Set([
    '--host', '--port', '--spki', '--code', '--nonce', '--pairing-file', '--session',
    '--prompt', '--listen-ms', '--answer-approval',
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) continue;
    if (takesValue.has(token)) {
      args[token.slice(2)] = argv[index + 1];
      index += 1;
    } else {
      args[token.slice(2)] = true;
    }
  }
  return args;
}

function defaultPairingFile() {
  const home = process.env.DSH_HOME && String(process.env.DSH_HOME).trim()
    ? String(process.env.DSH_HOME)
    : path.join(os.homedir(), '.dsh-desktop');
  return path.join(home, 'dsh-remote', 'pairing.json');
}

function readPairingFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function log(...parts) {
  console.log(...parts);
}

function summaryOf(frame) {
  if (!frame || typeof frame !== 'object') return String(frame);
  if (frame.t === 'snapshot') {
    return `snapshot sid=${frame.sid} session=${frame.d.session?.id} cursor=${frame.d.cursor} entries=${frame.d.entries?.length} hasMore=${frame.d.hasMore}`;
  }
  if (frame.t === 'item') {
    return `item sid=${frame.sid}${frame.seq !== undefined ? ` seq=${frame.seq}` : ''} kind=${frame.d?.kind} type=${frame.d?.type}`;
  }
  if (frame.t === 'evt') return `evt seq=${frame.seq} ${frame.ev}`;
  if (frame.t === 'res') return `res id=${frame.id} ok=${frame.ok}${frame.ok ? '' : ` code=${frame.e?.code}`}`;
  if (frame.t === 'challenge') return 'challenge';
  if (frame.t === 'ready') return `ready device=${frame.device?.id} role=${frame.device?.role} dsh=${frame.server?.dshVersion}`;
  return frame.t;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const pairingFileArg = typeof args['pairing-file'] === 'string' ? args['pairing-file'] : defaultPairingFile();
  const file = readPairingFile(pairingFileArg);

  const host = typeof args.host === 'string' ? args.host : file?.host ?? '127.0.0.1';
  const port = Number(typeof args.port === 'string' ? args.port : file?.port ?? 52490);
  const pinnedSpki = typeof args.spki === 'string' ? args.spki : file?.spkiSha256 ?? null;
  const code = typeof args.code === 'string' ? args.code : file?.code;
  const nonce = typeof args.nonce === 'string' ? args.nonce : file?.nonce;
  const listenMs = Number(args['listen-ms'] ?? 5000);
  const answerApproval = typeof args['answer-approval'] === 'string' ? args['answer-approval'] : null;

  if (!port) throw new Error('--port is required (or a pairing file with a port)');
  if (!code || !nonce) {
    throw new Error(
      `pairing code/nonce are required. Pass --code/--nonce or start the desktop pairing window ` +
        `(the plugin mirrors it to ${pairingFileArg}).`,
    );
  }

  log(`→ endpoint ${host}:${port} pin=${pinnedSpki ? pinnedSpki.slice(0, 12) + '…' : 'none'}`);

  // 1) health (no auth; SPKI pin enforced)
  const health = await httpsRequest({ host, port, path: '/v1/health', pinnedSpki });
  log(`← health ${health.status} proto=${health.json?.proto} dsh=${health.json?.server?.dshVersion} pairingOpen=${health.json?.pairingOpen} insecure=${health.json?.insecure}`);
  if (health.json?.proto !== 1) throw new Error(`unsupported proto ${health.json?.proto}`);
  if (health.json?.tls?.sha256 && pinnedSpki && health.json.tls.sha256 !== pinnedSpki) {
    throw new Error('TLS SPKI pin mismatch between /v1/health and the pairing payload');
  }

  // 2) pair
  const deviceKey = generateDeviceKeyPair();
  const pairBody = {
    v: 1,
    nonce,
    code,
    device: { name: 'Fake Pad', platform: 'android', appVersion: '0.1.0-devclient', publicKey: deviceKey.publicKeyBase64Url },
  };
  const pair = await httpsRequest({ host, port, method: 'POST', path: '/v1/pair', body: pairBody, pinnedSpki });
  log(`← pair ${pair.status} ${JSON.stringify(pair.json)}`);
  let deviceId = pair.json?.deviceId;
  if (pair.status === 202 && pair.json?.pairingId) {
    const pairingId = pair.json.pairingId;
    log('… pairing is waiting for desktop confirmation');
    const deadline = Date.now() + 180_000;
    for (;;) {
      if (Date.now() > deadline) throw new Error('pairing was not confirmed by the desktop in time');
      const status = await httpsRequest({ host, port, path: `/v1/pair/status?pairingId=${encodeURIComponent(pairingId)}`, pinnedSpki });
      if (status.json?.state === 'approved') {
        deviceId = status.json.deviceId;
        log(`← pair/status approved device=${deviceId} role=${status.json.role}`);
        break;
      }
      if (status.json?.state === 'denied' || status.json?.state === 'expired') {
        throw new Error(`pairing ${status.json.state}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  if (!deviceId) throw new Error(`pair failed: ${JSON.stringify(pair.json)}`);

  // 3) WSS challenge -> auth -> ready
  const ws = new SecureWebSocketClient({ host, port, pinnedSpki });
  ws.on('error', (error) => log(`!! ws error ${error.message}`));
  await ws.connect();
  const challenge = await ws.waitFor((frame) => frame.t === 'challenge');
  const signature = signDetached(deviceKey.privateKey, challenge.nonce);
  ws.send({ v: 1, t: 'auth', deviceId, sig: signature, app: { version: '0.1.0-devclient', sdk: 34, locale: 'zh-CN' } });
  const ready = await ws.waitFor((frame) => frame.t === 'ready' || frame.t === 'error');
  log(`← ${summaryOf(ready)}`);
  if (ready.t !== 'ready') throw new Error(`WS auth failed: ${JSON.stringify(ready)}`);

  // 4) session.list
  const list = await ws.request('session.list', { limit: 20 });
  log(`← ${summaryOf(list)} sessions=${list.r?.items?.length ?? 0}`);
  for (const item of (list.r?.items ?? []).slice(0, 10)) {
    log(`   • ${item.id} [${item.status}] ${item.title ?? '(untitled)'}`);
  }
  const sessionId = typeof args.session === 'string' ? args.session : list.r?.items?.[0]?.id;
  if (!sessionId) {
    log('! no session available to open; stopping after session.list');
    ws.close();
    return;
  }

  // 5) session.open
  ws.send({ v: 1, t: 'open', sid: 'st1', m: 'session.open', p: { sessionId, sinceSeq: null, maxMessages: 50 } });
  const snapshot = await ws.waitFor((frame) => frame.t === 'snapshot' && frame.sid === 'st1');
  log(`← ${summaryOf(snapshot)}`);
  if (typeof args.prompt === 'string' && args.prompt) {
    const promptResult = await ws.request('session.prompt', {
      requestId: `devclient-${Date.now()}`,
      sessionId,
      mode: 'queue',
      content: [{ type: 'text', text: args.prompt }],
    });
    log(`← prompt ${summaryOf(promptResult)} ${JSON.stringify(promptResult.r)}`);
  }

  // 6) print live frames + optionally answer approvals
  const deadline = Date.now() + (Number.isFinite(listenMs) ? listenMs : 5000);
  const seen = new Set();
  const answered = new Set();
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    for (const frame of ws.frames) {
      const key = `${frame.t}:${frame.sid ?? ''}:${frame.id ?? ''}:${frame.seq ?? ''}:${frame.d?.type ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (frame.t === 'challenge' || frame.t === 'ready') continue;
      log(`← ${summaryOf(frame)}`);
      if (frame.t === 'evt' && frame.ev === 'approval.request') {
        log(`   approval ${frame.d.id} ${frame.d.toolName} ${frame.d.context?.command ?? ''}`.trim());
        if (answerApproval && !answered.has(frame.d.id)) {
          answered.add(frame.d.id);
          const answer = await ws.request('approval.answer', {
            requestId: `devclient-answer-${frame.d.id}`,
            sessionId: frame.d.sessionId,
            callId: frame.d.callId,
            decision: answerApproval === 'deny' ? 'deny' : 'allow',
          });
          log(`← approval.answer ${summaryOf(answer)}`);
        }
      }
    }
  }

  ws.close();
  log('✔ dev-client flow complete');
}

main().then(
  () => setTimeout(() => process.exit(0), 200),
  (error) => {
    console.error(`✖ dev-client failed: ${error && error.message}`);
    process.exit(1);
  },
);
