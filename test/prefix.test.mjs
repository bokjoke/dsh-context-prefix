import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createPrefixStreamHandler,
  getInternalRequests,
  isHumanUserMessage,
  prefixUserMessages,
  resolveConfiguredPrefix,
} from '../lib/prefix.js';

const text = (value) => ({ type: 'text', text: value });

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function humanMessage(id, content = [text(`message ${id}`)], rpcId = `rpc-${id}`) {
  return {
    id,
    role: 'user',
    source: { kind: 'user', rpcId },
    content,
  };
}

function otherUserMessage(id, kind, extra = {}) {
  return {
    id,
    role: 'user',
    source: { kind, ...extra },
    content: [text(`${kind} notice`)],
  };
}

/**
 * Mirrors the real `llm/stream` waterfall:
 *   handler -> (marked clone) -> handler(skip) -> adapter
 * The adapter yields the exact request object it received, so tests can
 * inspect what would have been serialized by a provider.
 */
function createPipeline({ prefix = '' } = {}) {
  const marked = new WeakSet();
  const adapterCalls = [];
  const markCalls = [];
  let currentPrefix = prefix;
  let handler;

  const adapter = async function* (options) {
    adapterCalls.push(options);
    yield { kind: 'adapter-request', options };
  };
  const stream = (options) => handler(options, () => adapter(options));

  handler = createPrefixStreamHandler({
    isAgentLoopRequest: (options) => marked.has(options),
    markAgentLoopRequest: (options) => {
      markCalls.push(options);
      marked.add(options);
      return options;
    },
    stream: (options) => stream(options),
    getPrefix: () => currentPrefix,
    internalRequests: new WeakSet(),
  });

  return {
    adapterCalls,
    handler,
    markCalls,
    setPrefix(value) {
      currentPrefix = value;
    },
    /** Build and mark a deep-frozen request the way the agent loop does. */
    loopRequest(messages, extra = {}) {
      const request = { sessionId: 'session-1', messages, ...extra };
      marked.add(request);
      return deepFreeze(request);
    },
    /** A hand-built request like title generation; not marked by the loop. */
    unmarkedRequest(messages) {
      return deepFreeze({ sessionId: 'session-1', messages });
    },
    async run(request) {
      const chunks = [];
      for await (const chunk of stream(request)) chunks.push(chunk);
      return chunks;
    },
  };
}

test('prefixes every human user message with a leading text block', async () => {
  const pipeline = createPipeline({ prefix: '[PREFIX]\n' });
  const request = pipeline.loopRequest(
    [
      { role: 'system', content: [text('system prompt')] },
      humanMessage('u1', [text('first question')]),
      { role: 'assistant', id: 'a1', content: [text('first answer')] },
      humanMessage('u2', [text('second question')]),
    ],
    { model: 'deepseek-chat', extra: { keep: true } },
  );
  const before = structuredClone(request);

  const chunks = await pipeline.run(request);

  assert.equal(pipeline.adapterCalls.length, 1);
  assert.equal(pipeline.markCalls.length, 1);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].options, pipeline.adapterCalls[0]);

  const seen = pipeline.adapterCalls[0];
  assert.notEqual(seen, request);
  assert.equal(seen.model, 'deepseek-chat');
  assert.deepEqual(seen.extra, { keep: true });
  assert.deepEqual(seen.messages[1].content, [
    { type: 'text', text: '[PREFIX]\n' },
    { type: 'text', text: 'first question' },
  ]);
  assert.deepEqual(seen.messages[3].content, [
    { type: 'text', text: '[PREFIX]\n' },
    { type: 'text', text: 'second question' },
  ]);
  assert.equal(seen.messages[0], request.messages[0]);
  assert.equal(seen.messages[2], request.messages[2]);
  assert.equal(seen.messages[1].id, 'u1');
  assert.equal(seen.messages[1].source.rpcId, 'rpc-u1');

  // The loop's original deep-frozen request was never mutated.
  assert.deepEqual(request, before);
  assert.equal(request.messages[1].content.length, 1);
  assert.equal(request.messages[1].content[0].text, 'first question');
});

test('leaves synthetic notices, retries, agent relays, tool and assistant messages untouched', async () => {
  const pipeline = createPipeline({ prefix: 'P:' });
  const human = humanMessage('human', [text('real user text')]);
  const synthetic = otherUserMessage('synthetic', 'user');
  const retry = otherUserMessage('retry', 'retry');
  const agent = otherUserMessage('agent', 'agent-message');
  const instructions = otherUserMessage('instructions', 'agent-instructions');
  const tool = {
    role: 'tool',
    id: 'tool-1',
    source: { kind: 'tool' },
    content: [text('tool output')],
  };
  const request = pipeline.loopRequest([human, synthetic, retry, agent, instructions, tool]);

  await pipeline.run(request);

  const seen = pipeline.adapterCalls[0];
  const prefixed = seen.messages.filter((message) => isHumanUserMessage(message));
  assert.equal(prefixed.length, 1);
  assert.equal(prefixed[0].id, 'human');
  assert.equal(seen.messages[1], synthetic);
  assert.equal(seen.messages[2], retry);
  assert.equal(seen.messages[3], agent);
  assert.equal(seen.messages[4], instructions);
  assert.equal(seen.messages[5], tool);
  assert.equal(synthetic.content.length, 1);
  assert.equal(retry.content.length, 1);
  assert.equal(agent.content.length, 1);
});

test('preserves non-text content and message order', async () => {
  const pipeline = createPipeline({ prefix: 'P' });
  const image = { type: 'image', source: { type: 'base64', mediaType: 'image/png', data: 'AA==' } };
  const request = pipeline.loopRequest([
    humanMessage('u1', [image, text('look at this')]),
  ]);

  await pipeline.run(request);

  const content = pipeline.adapterCalls[0].messages[0].content;
  assert.equal(content.length, 3);
  assert.deepEqual(content[0], { type: 'text', text: 'P' });
  assert.equal(content[1], image);
  assert.deepEqual(content[2], { type: 'text', text: 'look at this' });
});

test('empty prefix is a no-op and calls next exactly once', async () => {
  const pipeline = createPipeline({ prefix: '' });
  const request = pipeline.loopRequest([humanMessage('u1')]);
  let nextCalls = 0;
  const sentinel = { sentinel: true };

  const result = pipeline.handler(request, () => {
    nextCalls += 1;
    return sentinel;
  });

  assert.equal(result, sentinel);
  assert.equal(nextCalls, 1);
  assert.equal(pipeline.markCalls.length, 0);

  await pipeline.run(request);
  assert.equal(pipeline.adapterCalls[0], request);
  assert.equal(request.messages[0].content.length, 1);
});

test('whitespace-only prefixes are meaningful and preserved byte-for-byte', async () => {
  const pipeline = createPipeline({ prefix: '  \n\t' });
  const request = pipeline.loopRequest([humanMessage('u1', [text('hello')])]);

  await pipeline.run(request);

  assert.deepEqual(pipeline.adapterCalls[0].messages[0].content[0], {
    type: 'text',
    text: '  \n\t',
  });
});

test('does not touch hand-built title/summary requests', async () => {
  const pipeline = createPipeline({ prefix: 'P' });
  const request = pipeline.unmarkedRequest([humanMessage('u1', [text('title source')])]);

  await pipeline.run(request);

  assert.equal(pipeline.adapterCalls.length, 1);
  assert.equal(pipeline.adapterCalls[0], request);
  assert.equal(pipeline.markCalls.length, 0);
  assert.equal(request.messages[0].content.length, 1);
});

test('does not touch requests without any human user message', async () => {
  const pipeline = createPipeline({ prefix: 'P' });
  const request = pipeline.loopRequest([
    otherUserMessage('synthetic', 'user'),
    otherUserMessage('agent', 'agent-message'),
  ]);

  await pipeline.run(request);

  assert.equal(pipeline.adapterCalls[0], request);
  assert.equal(pipeline.markCalls.length, 0);
});

test('applies the live prefix on each request, including reruns of one frozen request', async () => {
  const pipeline = createPipeline({ prefix: 'A: ' });
  const request = pipeline.loopRequest([humanMessage('u1', [text('question')])]);

  await pipeline.run(request);
  await pipeline.run(request);
  pipeline.setPrefix('B: ');
  await pipeline.run(request);

  assert.equal(pipeline.adapterCalls.length, 3);
  for (const seen of pipeline.adapterCalls) {
    const prefixBlocks = seen.messages[0].content.filter((block) => block.type === 'text');
    assert.equal(prefixBlocks.length, 2, 'exactly one injected prefix block per request');
  }
  assert.equal(pipeline.adapterCalls[0].messages[0].content[0].text, 'A: ');
  assert.equal(pipeline.adapterCalls[1].messages[0].content[0].text, 'A: ');
  assert.equal(pipeline.adapterCalls[2].messages[0].content[0].text, 'B: ');
  assert.equal(pipeline.adapterCalls[2].messages[0].content[1].text, 'question');
  assert.equal(request.messages[0].content.length, 1, 'durable/original request stays raw');
});

test('a cloned marked request passes through the listener only once', async () => {
  const pipeline = createPipeline({ prefix: 'P' });
  const request = pipeline.loopRequest([humanMessage('u1')]);

  await pipeline.run(request);

  assert.equal(pipeline.adapterCalls.length, 1);
  assert.equal(pipeline.markCalls.length, 1);
  assert.equal(pipeline.adapterCalls[0].messages[0].content.filter((b) => b.text === 'P').length, 1);
});

test('user-message predicate requires a real UI submission', () => {
  assert.equal(isHumanUserMessage(humanMessage('u1')), true);
  assert.equal(isHumanUserMessage(otherUserMessage('u1', 'user')), false, 'no rpcId: timeline notice');
  assert.equal(isHumanUserMessage(humanMessage('u1', [text('x')], '')), false, 'empty rpcId');
  assert.equal(isHumanUserMessage(otherUserMessage('u1', 'retry', { rpcId: 'r' })), false, 'retry kind');
  assert.equal(isHumanUserMessage(otherUserMessage('u1', 'agent-message', { rpcId: 'r' })), false, 'agent relay');
  assert.equal(isHumanUserMessage({ ...humanMessage('u1'), id: '' }), false);
  assert.equal(isHumanUserMessage({ ...humanMessage('u1'), role: 'assistant' }), false);
  assert.equal(isHumanUserMessage({ ...humanMessage('u1'), content: 'plain string' }), false);
  assert.equal(isHumanUserMessage(null), false);
});

test('prefixUserMessages returns the same array when nothing changes', () => {
  const messages = deepFreeze([otherUserMessage('synthetic', 'user')]);
  assert.equal(prefixUserMessages(messages, 'P'), messages);
  assert.equal(prefixUserMessages(null, 'P'), null);

  const withHuman = deepFreeze([humanMessage('u1')]);
  const result = prefixUserMessages(withHuman, 'P');
  assert.notEqual(result, withHuman);
  assert.equal(withHuman[0].content.length, 1);
  assert.deepEqual(result[0].content[0], { type: 'text', text: 'P' });
});

test('resolveConfiguredPrefix reads volatile getters and plain strings', () => {
  assert.equal(resolveConfiguredPrefix({ prefix: 'plain' }), 'plain');
  assert.equal(resolveConfiguredPrefix({ prefix: { get: () => 'live' } }), 'live');
  let current = 'first';
  const config = { prefix: { get: () => current } };
  assert.equal(resolveConfiguredPrefix(config), 'first');
  current = 'second';
  assert.equal(resolveConfiguredPrefix(config), 'second');
  assert.equal(resolveConfiguredPrefix({ prefix: { get: () => undefined } }), '');
  assert.equal(resolveConfiguredPrefix({}), '');
  assert.equal(resolveConfiguredPrefix(null), '');
});

test('the internal-request WeakSet is shared across plugin reloads', () => {
  assert.ok(getInternalRequests() instanceof WeakSet);
  assert.equal(getInternalRequests(), getInternalRequests());
  assert.equal(getInternalRequests(), getInternalRequests());
});

test('handler validates its dependencies', () => {
  const base = {
    isAgentLoopRequest: () => true,
    markAgentLoopRequest: (value) => value,
    stream: () => null,
    getPrefix: () => '',
  };
  assert.throws(() => createPrefixStreamHandler({ ...base, isAgentLoopRequest: null }), TypeError);
  assert.throws(() => createPrefixStreamHandler({ ...base, markAgentLoopRequest: null }), TypeError);
  assert.throws(() => createPrefixStreamHandler({ ...base, stream: null }), TypeError);
  assert.throws(() => createPrefixStreamHandler({ ...base, getPrefix: null }), TypeError);
});
