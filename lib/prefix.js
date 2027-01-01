/**
 * Pure, host-agnostic request transformation used by the Context Prefix plugin.
 *
 * Nothing in this module writes to the session log. It only builds a transient
 * copy of an outgoing model request, so the prefix never reaches the composer,
 * chat bubbles, or the durable conversation history.
 */

const INTERNAL_REQUESTS_SYMBOL = Symbol.for('dsh-context-prefix.internal-requests');

/**
 * A WeakSet shared across hot reloads of this plugin. Clones we create are
 * marked here before re-entering the LLM waterfall, so a reloaded copy of the
 * listener cannot stamp a second prefix onto the same request.
 */
export function getInternalRequests() {
  if (!(globalThis[INTERNAL_REQUESTS_SYMBOL] instanceof WeakSet)) {
    globalThis[INTERNAL_REQUESTS_SYMBOL] = new WeakSet();
  }
  return globalThis[INTERNAL_REQUESTS_SYMBOL];
}

/**
 * True only for a message that represents an actual user submission from the
 * DSH UI. Timeline notices are also `source.kind === 'user'`, but they are
 * synthesized without an `rpcId`; retries, agent instructions, subagent
 * relays, session references and tool/system messages use another `kind`.
 *
 * @param {any} message
 * @returns {boolean}
 */
export function isHumanUserMessage(message) {
  if (!message || message.role !== 'user') return false;
  if (typeof message.id !== 'string' || message.id.length === 0) return false;
  if (!Array.isArray(message.content)) return false;
  const source = message.source;
  if (!source || source.kind !== 'user') return false;
  return typeof source.rpcId === 'string' && source.rpcId.length > 0;
}

/**
 * Return a new messages array where every user-authored message starts with a
 * separate text block containing `prefix`. Returns the original array when
 * nothing is changed, which lets the caller skip cloning the whole request.
 *
 * The prefix is deliberately stored as its own block: original text and
 * non-text content are preserved exactly, and a prefix containing leading or
 * trailing whitespace is not normalized by a string concatenation step.
 *
 * @param {readonly any[]} messages
 * @param {string} prefix
 * @returns {readonly any[]}
 */
export function prefixUserMessages(messages, prefix) {
  if (!Array.isArray(messages)) return messages;
  if (typeof prefix !== 'string' || prefix.length === 0) return messages;

  let changed = false;
  const next = messages.map((message) => {
    if (!isHumanUserMessage(message)) return message;
    changed = true;
    return {
      ...message,
      content: [{ type: 'text', text: prefix }, ...message.content],
    };
  });
  return changed ? next : messages;
}

/**
 * Read the live prefix from the plugin config. Volatile schemastery fields are
 * exposed as getters by the loader; plain strings are accepted for tests and
 * for hosts that already unwrapped the value.
 *
 * @param {any} config
 * @returns {string}
 */
export function resolveConfiguredPrefix(config) {
  const field = config?.prefix;
  if (typeof field === 'string') return field;
  if (field && typeof field.get === 'function') {
    const value = field.get();
    return typeof value === 'string' ? value : '';
  }
  return '';
}

/**
 * Wrap the LLM stream hook in a testable handler.
 *
 * @param {object} deps
 * @param {(options: any) => boolean} deps.isAgentLoopRequest
 * @param {(options: any) => any} deps.markAgentLoopRequest
 * @param {(options: any) => any} deps.stream Calls `ctx.llm.stream(options)`
 *   and returns its AsyncIterable. Re-entering the waterfall is how the
 *   prefixed clone reaches the rest of the listeners and the adapter.
 * @param {() => string} deps.getPrefix Reads the current prefix.
 * @param {WeakSet<object>} [deps.internalRequests]
 * @returns {(options: any, next: () => any) => any}
 */
export function createPrefixStreamHandler({
  isAgentLoopRequest,
  markAgentLoopRequest,
  stream,
  getPrefix,
  internalRequests = getInternalRequests(),
}) {
  if (typeof isAgentLoopRequest !== 'function') {
    throw new TypeError('createPrefixStreamHandler: isAgentLoopRequest must be a function');
  }
  if (typeof markAgentLoopRequest !== 'function') {
    throw new TypeError('createPrefixStreamHandler: markAgentLoopRequest must be a function');
  }
  if (typeof stream !== 'function') {
    throw new TypeError('createPrefixStreamHandler: stream must be a function');
  }
  if (typeof getPrefix !== 'function') {
    throw new TypeError('createPrefixStreamHandler: getPrefix must be a function');
  }

  return function handleStream(options, next) {
    // Our own re-entrant clone: let the rest of the waterfall (including the
    // adapter) see it as-is.
    if (internalRequests.has(options)) return next();

    // Only normal agent-loop requests are eligible. Hand-built title/summary
    // requests are not marked by the loop and must stay untouched.
    if (!isAgentLoopRequest(options)) return next();

    const prefix = getPrefix();
    if (typeof prefix !== 'string' || prefix.length === 0) return next();

    const messages = prefixUserMessages(options?.messages, prefix);
    if (messages === options?.messages) return next();

    // Never mutate the loop's deep-frozen request. Build a shallow clone with
    // the new messages array, mark it as an agent-loop request, then re-enter
    // the LLM service so every downstream listener and the adapter see the
    // prefixed copy exactly once.
    const clone = markAgentLoopRequest({ ...options, messages });
    internalRequests.add(clone);
    return stream(clone);
  };
}
