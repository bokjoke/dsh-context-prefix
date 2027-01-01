/**
 * Context Prefix — host half.
 *
 * The prefix is injected in the `llm/stream` waterfall, after the agent loop
 * has built its request from the durable session log and before the provider
 * adapter serializes it. The session log, chat transcript and composer are
 * therefore never touched. See lib/prefix.js for the transformation itself.
 */
import { isAgentLoopRequest, markAgentLoopRequest } from '@deepseek-ai/dsh-llm';
import Schema from '@deepseek-ai/schemastery';

import {
  createPrefixStreamHandler,
  getInternalRequests,
  resolveConfiguredPrefix,
} from './lib/prefix.js';

export const name = 'context-prefix';

// The host injects the LLM service so the listener can re-enter the waterfall
// with a prefixed clone. The optional `settings` service is used only to
// declare this config as code-managed; the plugin still works without it.
export const inject = ['llm'];

export const Config = Schema.object({
  prefix: Schema.string()
    .default('')
    .volatile()
    .description('Text prepended to user messages in outgoing model requests. Not shown in chat.'),
});

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ prefix: { get(): string } }} config
 */
export function apply(ctx, config) {
  // Let the settings service manage the volatile config in place, so saving in
  // the UI takes effect on the next request without restarting the plugin.
  ctx.inject(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
  });

  const handleStream = createPrefixStreamHandler({
    isAgentLoopRequest,
    markAgentLoopRequest,
    stream: (options) => ctx.llm.stream(options),
    getPrefix: () => resolveConfiguredPrefix(config),
    internalRequests: getInternalRequests(),
  });

  // `prepend: true` puts this listener outside the built-in llm/stream
  // observers, so they observe the already-prefixed clone just once.
  ctx.on('llm/stream', handleStream, { prepend: true });
}
