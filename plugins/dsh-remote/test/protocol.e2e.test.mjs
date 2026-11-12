import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply } from '../index.js';
import { generateDeviceKeyPair, signDetached } from '../host/auth/signature.js';
import { SecureWebSocketClient, httpsRequest } from './ws-client.mjs';

const SESSION_ITEM = {
  sessionId: 'ses_1',
  updatedAt: 1_700_000_000_000,
  running: false,
  blank: false,
  agentAvailable: false,
  cwd: 'C:/proj/app',
  projections: { kind: 'sequenced', asOfSeq: 5, values: { title: 'Fix login' } },
};

function fakeTypertGateway(state) {
  return {
    async invoke({ namespace, method }) {
      if (namespace !== 'session') throw Object.assign(new Error('unknown namespace'), { code: 'gateway/method-unavailable' });
      switch (method) {
        case 'list':
          return { items: [SESSION_ITEM] };
        case 'projections':
          return {
            kind: 'sequenced',
            asOfSeq: 5,
            values: {
              title: 'Fix login',
              inbox: { 'next-turn': [] },
              modelSelection: { lastUsed: { provider: 'deepseek-official', model: 'deepseek-flash' } },
              agentPreset: 'standard',
            },
          };
        case 'prompt':
          state.promptCalls += 1;
          return { accepted: true };
        case 'cancel':
          return { accepted: true };
        default:
          throw Object.assign(new Error('not found'), { code: 'gateway/method-unavailable' });
      }
    },
    async stream({ method, args }) {
      if (method !== 'follow') throw Object.assign(new Error('not found'), { code: 'gateway/method-unavailable' });
      const sessionId = args.request.address.sessionId;
      return (async function* follow() {
        yield {
          type: 'snapshot',
          header: { version: 1, id: sessionId, createdAt: 1, isSeeded: false },
          cursor: 5,
          records: [
            { type: 'event', event: { type: 'turn/start', seq: 4, time: 1, data: { turn: 1 } } },
            {
              type: 'event',
              event: {
                type: 'user/message',
                seq: 5,
                time: 2,
                data: { id: 'm1', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } },
              },
            },
          ],
          hasMore: false,
          projections: { asOfSeq: 5, values: {} },
        };
        yield {
          type: 'event',
          event: {
            type: 'assistant/message',
            seq: 6,
            time: 3,
            data: { turn: 1, step: 1, message: { id: 'a1', content: [{ type: 'text', text: 'hello!' }] } },
          },
        };
        // Keep the stream open; the test closes the connection.
        await new Promise(() => {});
      })();
    },
  };
}

function createFakeCtx() {
  const disposers = [];
  const handlers = new Map();
  const routes = [];
  const ctx = {
    logger: () => ({ info() {}, warn() {}, error() {}, debug() {} }),
    get(name) {
      return name === 'typertGateway' ? ctx.__gateway : undefined;
    },
    on(name, listener) {
      const list = handlers.get(name) ?? [];
      list.push(listener);
      handlers.set(name, list);
      return () => {
        handlers.set(name, (handlers.get(name) ?? []).filter((entry) => entry !== listener));
      };
    },
    effect(execute) {
      const result = execute();
      if (typeof result === 'function') disposers.push(result);
      else if (result && typeof result.then === 'function') {
        disposers.push(() => result.then((disposer) => (typeof disposer === 'function' ? disposer() : undefined)));
      }
      return () => {};
    },
    connection: {
      createPeer: () => ({
        id: 'peer_owner',
        principal: { kind: 'owner' },
        interactions: 'none',
        dispose: async () => {},
      }),
      fetch: {
        register: (route) => {
          routes.push(route);
          return () => {};
        },
      },
    },
  };
  return { ctx, disposers, handlers, routes };
}

async function disposeAll(disposers) {
  for (const disposer of disposers.reverse()) {
    try {
      await disposer();
    } catch {
      // best effort
    }
  }
}

async function waitForFile(file, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (fs.existsSync(file)) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${file}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('plugin loads in a fake ctx harness and serves the full /v1 vertical slice', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-e2e-'));
  const previousHome = process.env.DSH_HOME;
  const previousEphemeral = process.env.DSH_REMOTE_TEST_ALLOW_EPHEMERAL;
  process.env.DSH_HOME = home;
  process.env.DSH_REMOTE_TEST_ALLOW_EPHEMERAL = '1';

  const state = { promptCalls: 0 };
  const { ctx, disposers, handlers, routes } = createFakeCtx();
  ctx.__gateway = fakeTypertGateway(state);

  /** @type {SecureWebSocketClient|null} */
  let ws = null;
  try {
    apply(ctx, {
      enabled: true,
      listenHost: 'loopback',
      port: 0,
      tls: { mode: 'auto' },
      pairConfirm: 'auto',
      approvalMode: 'phone-first',
      approvalTimeoutMs: 45_000,
    });

    const pairingFile = path.join(home, 'dsh-remote', 'pairing.json');
    await waitForFile(pairingFile);
    const pairing = JSON.parse(fs.readFileSync(pairingFile, 'utf8'));
    assert.match(pairing.code, /^\d{6}$/);
    assert.ok(pairing.nonce);
    assert.equal(pairing.host, '127.0.0.1');
    assert.ok(pairing.port > 0);
    const endpoint = { host: pairing.host, port: pairing.port, pinnedSpki: pairing.spkiSha256 };

    // 1) health (no auth, pin verified)
    const health = await httpsRequest({ ...endpoint, path: '/v1/health' });
    assert.equal(health.status, 200);
    assert.equal(health.json.proto, 1);
    assert.equal(health.json.server.name, 'dsh-remote');
    assert.equal(health.json.insecure, false);
    assert.equal(health.json.tls.sha256, pairing.spkiSha256);
    assert.equal(health.json.pairingOpen, true);

    // 2) pair (auto confirm)
    const deviceKey = generateDeviceKeyPair();
    const paired = await httpsRequest({
      ...endpoint,
      method: 'POST',
      path: '/v1/pair',
      body: {
        v: 1,
        nonce: pairing.nonce,
        code: pairing.code,
        device: { name: 'Fake Pad', platform: 'android', appVersion: '0.1.0', publicKey: deviceKey.publicKeyBase64Url },
      },
    });
    assert.equal(paired.status, 200);
    assert.equal(paired.json.state, 'approved');
    assert.equal(paired.json.role, 'approver');
    assert.ok(paired.json.deviceId);

    // 3) WSS challenge -> auth -> ready
    ws = new SecureWebSocketClient(endpoint);
    await ws.connect();
    const challenge = await ws.waitFor((message) => message.t === 'challenge');
    const signature = signDetached(deviceKey.privateKey, challenge.nonce);
    ws.send({
      v: 1,
      t: 'auth',
      deviceId: paired.json.deviceId,
      sig: signature,
      app: { version: '0.1.0', sdk: 34, locale: 'zh-CN' },
    });
    const ready = await ws.waitFor((message) => message.t === 'ready');
    assert.equal(ready.device.role, 'approver');
    assert.ok(ready.server.caps.includes('session.stream'));
    assert.equal(ready.limits.maxFrameBytes, 1024 * 1024);

    // 4) session.list
    const list = await ws.request('session.list', { limit: 10 });
    assert.equal(list.ok, true);
    assert.equal(list.r.items.length, 1);
    assert.equal(list.r.items[0].id, 'ses_1');
    assert.equal(list.r.items[0].title, 'Fix login');

    // 5) session.open snapshot + live item
    ws.send({ v: 1, t: 'open', sid: 'st1', m: 'session.open', p: { sessionId: 'ses_1', sinceSeq: null } });
    const snapshot = await ws.waitFor((message) => message.t === 'snapshot' && message.sid === 'st1');
    assert.equal(snapshot.d.session.id, 'ses_1');
    assert.equal(snapshot.d.cursor, 5);
    assert.equal(snapshot.d.entries.length, 2);
    assert.equal(snapshot.d.entries[1].type, 'user');
    const item = await ws.waitFor((message) => message.t === 'item' && message.sid === 'st1' && message.seq === 6);
    assert.equal(item.d.type, 'assistant');
    assert.deepEqual(item.d.blocks, [{ type: 'text', text: 'hello!' }]);

    // 6) prompt idempotency: same requestId returns the cached result once
    const promptParams = { requestId: 'r1', sessionId: 'ses_1', mode: 'queue', content: [{ type: 'text', text: 'go' }] };
    assert.equal((await ws.request('session.prompt', promptParams)).ok, true);
    assert.equal((await ws.request('session.prompt', promptParams)).ok, true);
    assert.equal(state.promptCalls, 1);

    // 7) duplicate open -> CONFLICT
    ws.send({ v: 1, t: 'open', sid: 'st1', m: 'session.open', p: { sessionId: 'ses_1' } });
    const conflict = await ws.waitFor((message) => message.t === 'error' && message.sid === 'st1');
    assert.equal(conflict.e.code, 'CONFLICT');

    // 8) unknown method -> NOT_FOUND
    const unknown = await ws.request('no.such.method', {});
    assert.equal(unknown.ok, false);
    assert.equal(unknown.e.code, 'NOT_FOUND');

    // 9) approval bridge: claim -> phone answer -> Host outcome + resolved event
    const approvalHandler = (handlers.get('approval/request') ?? [])[0];
    assert.ok(approvalHandler, 'approval answerer was registered');
    let delegated = 0;
    const outcomePromise = approvalHandler(
      {
        agent: { id: 'ses_1', session: { id: 'ses_1' } },
        toolName: 'bash',
        callId: 'call_1',
        reason: 'sandbox escalation',
        displayReason: { en: 'Run command' },
        signal: new AbortController().signal,
      },
      async () => {
        delegated += 1;
        return 'unavailable';
      },
    );
    const approvalEvent = await ws.waitFor((message) => message.t === 'evt' && message.ev === 'approval.request');
    assert.equal(approvalEvent.d.sessionId, 'ses_1');
    assert.equal(approvalEvent.d.callId, 'call_1');
    assert.equal(approvalEvent.d.mode, 'phone-first');
    assert.equal(typeof approvalEvent.d.expiresInMs, 'number');
    const answer = await ws.request('approval.answer', {
      requestId: 'ans1',
      sessionId: 'ses_1',
      callId: 'call_1',
      decision: 'allow',
    });
    assert.equal(answer.ok, true);
    assert.deepEqual(answer.r, { accepted: true });
    assert.equal(await outcomePromise, 'allowed-once');
    assert.equal(delegated, 0);
    const resolvedEvent = await ws.waitFor((message) => message.t === 'evt' && message.ev === 'approval.resolved');
    assert.deepEqual(resolvedEvent.d, { id: approvalEvent.d.id, decision: 'allow', by: 'phone' });
    // Double answer -> 409 already_resolved (idempotent conflict)
    const doubleAnswer = await ws.request('approval.answer', {
      requestId: 'ans2',
      sessionId: 'ses_1',
      callId: 'call_1',
      decision: 'deny',
    });
    assert.equal(doubleAnswer.ok, false);
    assert.equal(doubleAnswer.e.code, 'CONFLICT');
    assert.equal(doubleAnswer.e.details.reason, 'already_resolved');

    // 10) approval.pending is empty after resolution and device.self works
    const pending = await ws.request('approval.pending', {});
    assert.deepEqual(pending.r.items, []);
    const self = await ws.request('device.self', {});
    assert.equal(self.r.id, paired.json.deviceId);
    assert.equal(self.r.role, 'approver');
    assert.ok(self.r.actions.includes('approval.answer'));

    // 11) panel routes are registered owner-only
    assert.ok(routes.some((route) => route.path === '/api/dsh-remote/state'));
    assert.ok(routes.some((route) => route.path === '/api/dsh-remote/pair/open'));
    assert.ok(routes.some((route) => route.path === '/api/dsh-remote/device/revoke'));
  } finally {
    try {
      ws?.close();
    } catch {
      // ignore
    }
    await disposeAll(disposers);
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    if (previousEphemeral === undefined) delete process.env.DSH_REMOTE_TEST_ALLOW_EPHEMERAL;
    else process.env.DSH_REMOTE_TEST_ALLOW_EPHEMERAL = previousEphemeral;
    try {
      fs.rmSync(home, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});
