/**
 * The brain: Claude, asked for one structured answer at a time.
 *
 * Everything criti decides — what to ask next, how an answer scores, what the
 * verdict says — goes through `think()`. The voice model only ever speaks; it
 * never sees the briefing and never decides anything.
 *
 * Credentials are whatever the machine already has:
 *   - Bedrock when CRITI_BRAIN=bedrock, or when Claude Code itself is set up for it
 *     (CLAUDE_CODE_USE_BEDROCK=1). AWS credentials come from the usual chain.
 *   - Otherwise the Anthropic API: ANTHROPIC_API_KEY, or an `ant auth login` profile.
 */
import Anthropic from '@anthropic-ai/sdk';

const truthy = (v) => /^(1|true|yes)$/i.test(String(v || '').trim());

export function brainConfig(env = process.env) {
  const forced = String(env.CRITI_BRAIN || '').trim().toLowerCase();
  const bedrock = forced ? forced === 'bedrock' : truthy(env.CLAUDE_CODE_USE_BEDROCK);
  if (bedrock) {
    return {
      provider: 'bedrock',
      region: env.AWS_REGION || env.AWS_DEFAULT_REGION || 'us-east-1',
      model: env.CRITI_MODEL || env.ANTHROPIC_MODEL || 'us.anthropic.claude-opus-5-5',
    };
  }
  return { provider: 'anthropic', model: env.CRITI_MODEL || 'claude-opus-5-5' };
}

async function makeClient(config) {
  if (config.provider === 'bedrock') {
    const { AnthropicBedrock } = await import('@anthropic-ai/bedrock-sdk');
    return new AnthropicBedrock({ awsRegion: config.region });
  }
  return new Anthropic();
}

export class BrainError extends Error {}

/**
 * A brain backed by Claude.
 *
 * `think({ system, prompt, schema, effort })` returns the parsed JSON object.
 * `system` is a list of strings, most stable first, so the briefing is paid for
 * once per interview rather than once per turn.
 */
export function createBrain(config = brainConfig()) {
  let client = null;

  /**
   * `onText(soFar)` is called with the JSON text as it streams, so a caller can act
   * on a field the moment it is complete — the interviewer speaks its line while
   * Claude is still writing its private notes.
   */
  async function think({ system, prompt, schema, effort = 'low', maxTokens = 8000, onText }) {
    client ||= await makeClient(config);
    // A breakpoint per block (at most three are passed): the persona and rubric are
    // shared by every interview, the briefing by every turn of one.
    const blocks = system.map((text) => ({ type: 'text', text, cache_control: { type: 'ephemeral' } }));

    const stream = client.messages.stream({
      model: config.model,
      max_tokens: maxTokens,
      system: blocks,
      messages: [{ role: 'user', content: prompt }],
      output_config: { effort, format: { type: 'json_schema', schema } },
    });
    if (onText) {
      let soFar = '';
      stream.on('text', (delta) => { soFar += delta; onText(soFar); });
    }
    const message = await stream.finalMessage();

    if (message.stop_reason === 'refusal') {
      throw new BrainError('Claude declined to answer this turn');
    }
    if (message.stop_reason === 'max_tokens') {
      throw new BrainError('Claude ran out of room before finishing its answer');
    }
    const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    try {
      return JSON.parse(text);
    } catch {
      throw new BrainError('Claude returned something that is not the JSON asked for');
    }
  }

  /** Write the cached prefix ahead of time, so the first real turn reads it. */
  async function warm(system) {
    try {
      await think({ system, prompt: 'Reply with an empty object.', schema: { type: 'object', properties: {}, additionalProperties: false }, maxTokens: 64 });
    } catch { /* warming is an optimisation; a failure here costs only speed */ }
  }

  return { think, warm, config };
}
