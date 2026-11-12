import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createPendingBook,
  createStrategy,
  raceDecision,
} from '../host/approval/decision.js';
import { createApprovalBridge } from '../host/approval/bridge.js';

function fakeRequest(overrides = {}) {
  return {
    agent: { id: 'ses_1', session: { id: 'ses_1' } },
    toolName: 'bash',
    callId: 'call_1',
    reason: 'sandbox escalation',
    displayReason: { en: 'Run command', zh: '执行命令' },
    signal: new AbortController().signal,
    ...overrides,
  };
}

function fakeConnections({ online = true } = {}) {
  const broadcasts = [];
  return {
    onlineApproverCount: () => (online ? 1 : 0),
    broadcastEvent: (ev, d) => broadcasts.push({ ev, d }),
    subscribersOf: () => [],
    broadcasts,
  };
}

function fakePump() {
  const calls = [];
  return {
    findToolCall: () => ({ name: 'bash', args: JSON.stringify({ command: 'rm -rf build', cwd: 'C:/proj' }) }),
    summaryOf: () => ({ id: 'ses_1', cwd: 'C:/proj' }),
    overrideStatus: (sessionId, status) => calls.push({ sessionId, status }),
    broadcast: (ev, d) => calls.push({ ev, d }),
    calls,
  };
}

test('phone-first claims only when an approver is online', () => {
  const online = createStrategy('phone-first', { isApproverOnline: () => true });
  assert.equal(online.shouldClaim(fakeRequest()), true);
  const offline = createStrategy('phone-first', { isApproverOnline: () => false });
  assert.equal(offline.shouldClaim(fakeRequest()), false);
  assert.equal(createStrategy('observe', { isApproverOnline: () => true }).shouldClaim(fakeRequest()), false);
  assert.equal(createStrategy('off', { isApproverOnline: () => true }).shouldClaim(fakeRequest()), false);
  const filtered = createStrategy('phone-first', { isApproverOnline: () => true, tools: ['write'] });
  assert.equal(filtered.shouldClaim(fakeRequest({ toolName: 'bash' })), false);
  assert.equal(filtered.shouldClaim(fakeRequest({ toolName: 'write' })), true);
});

test('raceDecision: answer first, timeout, abort', async () => {
  const answer = await raceDecision({ answer: Promise.resolve('allow'), signal: undefined, timeoutMs: 1_000 });
  assert.deepEqual(answer, { kind: 'answer', decision: 'allow' });

  const timeout = await raceDecision({ answer: new Promise(() => {}), signal: undefined, timeoutMs: 20 });
  assert.deepEqual(timeout, { kind: 'timeout' });

  const preAborted = new AbortController();
  preAborted.abort();
  const aborted = await raceDecision({ answer: new Promise(() => {}), signal: preAborted.signal, timeoutMs: 1_000 });
  assert.deepEqual(aborted, { kind: 'abort' });

  const controller = new AbortController();
  const pending = raceDecision({ answer: new Promise(() => {}), signal: controller.signal, timeoutMs: 5_000 });
  setTimeout(() => controller.abort(), 10);
  assert.deepEqual(await pending, { kind: 'abort' });

  const rejected = await raceDecision({ answer: Promise.reject(new Error('boom')), signal: undefined, timeoutMs: 1_000 });
  assert.deepEqual(rejected, { kind: 'error' });
});

test('pending book: first answer wins, second answer is 409 already_resolved', async () => {
  const book = createPendingBook({ now: () => 1_000 });
  const settled = [];
  const record = book.add({
    sessionId: 'ses_1',
    callId: 'call_1',
    toolName: 'bash',
    expiresAt: 2_000,
    settle: (decision) => settled.push(decision),
  });
  assert.equal(book.isPending({ sessionId: 'ses_1', callId: 'call_1' }), true);
  assert.equal(book.find({ id: record.id }).toolName, 'bash');
  const first = book.answer({ id: record.id, decision: 'allow', deviceId: 'dev_1' });
  assert.equal(first.ok, true);
  assert.deepEqual(settled, ['allow']);
  const second = book.answer({ id: record.id, decision: 'deny', deviceId: 'dev_2' });
  assert.equal(second.ok, false);
  assert.equal(second.error, 'CONFLICT');
  assert.equal(second.details.reason, 'already_resolved');
  assert.equal(second.details.by, 'phone');
  const unknown = book.answer({ sessionId: 'ses_x', callId: 'call_x', decision: 'allow' });
  assert.equal(unknown.error, 'NOT_FOUND');
});

test('pending book: timeout resolution makes a late answer a 409 by system', () => {
  const book = createPendingBook({ now: () => 1_000 });
  const record = book.add({ sessionId: 'ses_1', callId: 'call_1', toolName: 'bash', expiresAt: 2_000 });
  assert.equal(book.markResolved(record, { decision: 'timeout', by: 'system' }), true);
  assert.equal(book.markResolved(record, { decision: 'allow', by: 'phone' }), false);
  book.remove(record);
  const late = book.answer({ sessionId: 'ses_1', callId: 'call_1', decision: 'allow' });
  assert.equal(late.error, 'CONFLICT');
  assert.equal(late.details.by, 'system');
  assert.equal(late.details.decision, 'timeout');
});

test('bridge: online phone answers allow -> Host allowed-once + resolved broadcast', async () => {
  const connections = fakeConnections({ online: true });
  const pump = fakePump();
  let handler = null;
  const seam = { start: (fn) => { handler = fn; return () => {}; } };
  const config = { approvalMode: 'phone-first', approvalTimeoutMs: 5_000, approvalTools: [], requireDesktopConfirm: false };
  const bridge = createApprovalBridge({ config, connections, pump, seam, log: { info() {}, warn() {} } });
  bridge.start();
  assert.ok(handler);
  const outcomePromise = handler(fakeRequest(), async () => 'delegated');
  // Wait for the claim to register, then answer from the phone.
  await new Promise((resolve) => setTimeout(resolve, 5));
  const pending = bridge.pending({ sessionId: 'ses_1' });
  assert.equal(pending.items.length, 1);
  assert.equal(pending.items[0].toolName, 'bash');
  assert.equal(pending.items[0].mode, 'phone-first');
  assert.equal(pending.items[0].context.enriched, true);
  assert.equal(pending.items[0].context.command, 'rm -rf build');
  bridge.answer({ id: pending.items[0].id, decision: 'allow', deviceId: 'dev_1' });
  assert.equal(await outcomePromise, 'allowed-once');
  const requested = pump.calls.find((call) => call.ev === 'approval.request');
  assert.ok(requested);
  const resolved = pump.calls.find((call) => call.ev === 'approval.resolved');
  assert.deepEqual(resolved.d, { id: pending.items[0].id, decision: 'allow', by: 'phone' });
  assert.equal(bridge.pendingCount(), 0);
});

test('bridge: offline delegates immediately (no claim)', async () => {
  const connections = fakeConnections({ online: false });
  const pump = fakePump();
  let handler = null;
  const seam = { start: (fn) => { handler = fn; return () => {}; } };
  const config = { approvalMode: 'phone-first', approvalTimeoutMs: 5_000, approvalTools: [], requireDesktopConfirm: false };
  const bridge = createApprovalBridge({ config, connections, pump, seam, log: { info() {}, warn() {} } });
  bridge.start();
  const outcome = await handler(fakeRequest(), async () => 'delegated');
  assert.equal(outcome, 'delegated');
  assert.equal(bridge.pendingCount(), 0);
});

test('bridge: timeout delegates through next() and broadcasts timeout', async () => {
  const connections = fakeConnections({ online: true });
  const pump = fakePump();
  let handler = null;
  const seam = { start: (fn) => { handler = fn; return () => {}; } };
  const config = { approvalMode: 'phone-first', approvalTimeoutMs: 20, approvalTools: [], requireDesktopConfirm: false };
  const bridge = createApprovalBridge({ config, connections, pump, seam, log: { info() {}, warn() {} } });
  bridge.start();
  const outcome = await handler(fakeRequest(), async () => 'delegated');
  assert.equal(outcome, 'delegated');
  const resolved = pump.calls.find((call) => call.ev === 'approval.resolved');
  assert.equal(resolved.d.decision, 'timeout');
  assert.equal(resolved.d.by, 'system');
  assert.equal(bridge.pendingCount(), 0);
});

test('bridge: abort resolves cancelled', async () => {
  const connections = fakeConnections({ online: true });
  const pump = fakePump();
  let handler = null;
  const seam = { start: (fn) => { handler = fn; return () => {}; } };
  const config = { approvalMode: 'phone-first', approvalTimeoutMs: 5_000, approvalTools: [], requireDesktopConfirm: false };
  const bridge = createApprovalBridge({ config, connections, pump, seam, log: { info() {}, warn() {} } });
  bridge.start();
  const controller = new AbortController();
  const outcomePromise = handler(fakeRequest({ signal: controller.signal }), async () => 'delegated');
  setTimeout(() => controller.abort(), 10);
  assert.equal(await outcomePromise, 'cancelled');
  const resolved = pump.calls.find((call) => call.ev === 'approval.resolved');
  assert.equal(resolved.d.decision, 'cancelled');
});

test('bridge: observe mode never claims', async () => {
  const connections = fakeConnections({ online: true });
  const pump = fakePump();
  let handler = null;
  const seam = { start: (fn) => { handler = fn; return () => {}; } };
  const config = { approvalMode: 'observe', approvalTimeoutMs: 5_000, approvalTools: [], requireDesktopConfirm: false };
  const bridge = createApprovalBridge({ config, connections, pump, seam, log: { info() {}, warn() {} } });
  bridge.start();
  const outcome = await handler(fakeRequest(), async () => 'delegated');
  assert.equal(outcome, 'delegated');
  const mirrored = pump.calls.find((call) => call.ev === 'approval.request');
  assert.equal(mirrored.d.mode, 'observe');
  assert.equal(bridge.pendingCount(), 0);
});

test('bridge: throwing request never propagates and delegates', async () => {
  const connections = fakeConnections({ online: true });
  const pump = fakePump();
  let handler = null;
  const seam = { start: (fn) => { handler = fn; return () => {}; } };
  const config = { approvalMode: 'phone-first', approvalTimeoutMs: 5_000, approvalTools: [], requireDesktopConfirm: false };
  const bridge = createApprovalBridge({ config, connections, pump, seam, log: { info() {}, warn() {} } });
  bridge.start();
  let delegated = 0;
  const badRequest = fakeRequest();
  Object.defineProperty(badRequest, 'agent', {
    get() {
      throw new Error('boom');
    },
  });
  const result = await handler(badRequest, async () => {
    delegated += 1;
    return 'delegated';
  });
  assert.equal(result, 'delegated');
  assert.equal(delegated, 1);
  assert.equal(bridge.pendingCount(), 0);
});
