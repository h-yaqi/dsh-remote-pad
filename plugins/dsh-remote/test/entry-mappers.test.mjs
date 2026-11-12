import test from 'node:test';
import assert from 'node:assert/strict';

import { createEntryMappers, mapBlocks } from '../host/events/entry-mappers.js';

const mappers = createEntryMappers();

test('turn start/end normalize', () => {
  assert.deepEqual(mappers.map({ type: 'turn/start', seq: 4, time: 1, data: { turn: 1 } }), {
    kind: 'entry',
    es: 4,
    type: 'turn.start',
    turn: 1,
  });
  assert.deepEqual(
    mappers.map({ type: 'turn/end', seq: 5, time: 1, data: { turn: 1, reason: { kind: 'completed' } } }),
    { kind: 'entry', es: 5, type: 'turn.end', turn: 1, reason: 'completed' },
  );
});

test('user message carries flat blocks and messageId', () => {
  const entry = mappers.map({
    type: 'user/message',
    seq: 7,
    time: 1,
    data: { id: 'm1', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } },
  });
  assert.equal(entry.type, 'user');
  assert.equal(entry.es, 7);
  assert.equal(entry.messageId, 'm1');
  assert.deepEqual(entry.blocks, [{ type: 'text', text: 'hello' }]);
});

test('assistant message maps text/reasoning/tool-call/image/file blocks', () => {
  const entry = mappers.map({
    type: 'assistant/message',
    seq: 9,
    time: 1,
    data: {
      turn: 1,
      step: 1,
      usage: { inputTokens: 1, outputTokens: 2 },
      message: {
        id: 'a1',
        content: [
          { type: 'text', text: 'done' },
          { type: 'reasoning', text: 'think' },
          { type: 'tool-call', id: 'call_1', name: 'bash', arguments: '{"command":"ls"}' },
          { type: 'image', attachment: { attachmentId: 'att_1', mediaType: 'image/png', bytes: 10, width: 2, height: 3, name: 'a.png' } },
          { type: 'file', attachment: { attachmentId: 'att_2', name: 'spec.pdf', bytes: 99 } },
          { type: 'developer-only-unknown' },
        ],
      },
    },
  });
  assert.equal(entry.type, 'assistant');
  assert.equal(entry.messageId, 'a1');
  assert.equal(entry.usage.inputTokens, 1);
  assert.deepEqual(entry.blocks.map((block) => block.type), ['text', 'reasoning', 'tool-call', 'image', 'file']);
  assert.deepEqual(entry.blocks[2], { type: 'tool-call', callId: 'call_1', name: 'bash', arguments: '{"command":"ls"}' });
  assert.equal(entry.blocks[3].attachmentId, 'att_1');
});

test('tool call and tool result map with callId and error', () => {
  const call = mappers.map({ type: 'tool/call', seq: 11, time: 1, data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: '{}' } });
  assert.deepEqual(call, { kind: 'entry', es: 11, type: 'tool.call', callId: 'c1', name: 'bash', args: '{}', turn: 1, step: 1 });
  const result = mappers.map({
    type: 'tool/result',
    seq: 12,
    time: 1,
    data: { turn: 1, step: 1, message: { source: { kind: 'tool', callId: 'c1' }, content: [{ type: 'text', text: 'ok' }] } },
  });
  assert.equal(result.type, 'tool.result');
  assert.equal(result.callId, 'c1');
  assert.equal(result.ok, true);
  const failed = mappers.map({
    type: 'tool/result',
    seq: 13,
    time: 1,
    data: { message: { source: { callId: 'c1' }, isError: true, content: [] }, error: { name: 'E', code: 'X', reason: 'no' } },
  });
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.error, { name: 'E', code: 'X', reason: 'no' });
});

test('title / model / approval / compaction mappings', () => {
  assert.equal(mappers.map({ type: 'session/title', seq: 1, time: 1, data: { title: 'Fix login' } }).title, 'Fix login');
  const model = mappers.map({
    type: 'model/selection',
    seq: 2,
    time: 1,
    data: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' },
  });
  assert.deepEqual(model, {
    kind: 'entry',
    es: 2,
    type: 'model',
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    reasoningEffort: 'high',
  });
  assert.equal(mappers.map({ type: 'approval/asked', seq: 3, time: 1, data: { toolName: 'bash', callId: 'c' } }).type, 'approval.asked');
  assert.equal(
    mappers.map({ type: 'approval/decided', seq: 4, time: 1, data: { callId: 'c', outcome: 'allowed-once' } }).outcome,
    'allowed-once',
  );
  const compaction = mappers.map({ type: 'compaction/start', seq: 5, time: 1, data: {} });
  assert.equal(compaction.type, 'compaction');
  assert.equal(compaction.kind, 'start');
});

test('unknown events map to ignorable unknown; step events are dropped', () => {
  const unknown = mappers.map({ type: 'some/future-event', seq: 8, time: 1, data: {} });
  assert.equal(unknown.type, 'unknown');
  assert.equal(unknown.ignorable, true);
  assert.equal(unknown.es, 8);
  assert.equal(mappers.map({ type: 'step/start', seq: 9, time: 1, data: { turn: 1, step: 1 } }), null);
  assert.equal(mappers.map(null), null);
});

test('mapBlocks tolerates malformed content', () => {
  assert.deepEqual(mapBlocks(undefined), []);
  assert.deepEqual(mapBlocks([null, 42, { type: 'text', text: 7 }]), [{ type: 'text', text: '7' }]);
});
