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
 *   - The Anthropic API when ANTHROPIC_API_KEY is set, or CRITI_BRAIN=anthropic
 *     (which also covers an `ant auth login` profile).
 *   - Otherwise Claude Code (CRITI_BRAIN=claude-code): each turn is one `claude -p`
 *     run with no tools, on whatever Claude Code is logged in as — the same login
 *     the study uses. A few seconds slower per turn, but needs no key.
 */
import Anthropic from '@anthropic-ai/sdk';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
  const viaApi = forced ? forced === 'anthropic' : Boolean(env.ANTHROPIC_API_KEY);
  if (!viaApi) return { provider: 'claude-code', model: env.CRITI_MODEL || 'claude-opus-5-5', bin: env.CRITI_CLAUDE_BIN || 'claude' };
  return { provider: 'anthropic', model: env.CRITI_MODEL || 'claude-opus-5-5' };
}

/** The `claude -p` arguments for one brain turn: no tools, no settings, JSON out. */
export function claudeCodeArgs({ model, effort, schema, systemFile }) {
  return [
    '-p',
    '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--no-session-persistence',
    '--setting-sources', '',
    '--tools', '',
    '--system-prompt-file', systemFile,
    '--json-schema', JSON.stringify(schema),
    '--model', model,
    '--effort', effort,
  ];
}

/** One turn through Claude Code. Resolves to the parsed object. */
function thinkViaClaudeCode(config, { system, prompt, schema, effort, onText, timeoutMs = 5 * 60_000 }) {
  const dir = mkdtempSync(join(tmpdir(), 'criti-brain-'));
  const systemFile = join(dir, 'system.md');
  writeFileSync(systemFile, system.join('\n\n'), { mode: 0o600 });
  return new Promise((resolve, reject) => {
    const child = spawn(config.bin, claudeCodeArgs({ model: config.model, effort, schema, systemFile }), { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
    let buffer = '';
    let stderr = '';
    let soFar = '';
    let result = null;
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        const delta = event.type === 'stream_event' && event.event?.delta;
        if (onText && delta?.type === 'input_json_delta' && delta.partial_json) { soFar += delta.partial_json; onText(soFar); }
        if (event.type === 'result') result = event;
      }
    });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    const done = () => { clearTimeout(timer); rmSync(dir, { recursive: true, force: true }); };
    child.on('error', (err) => { done(); reject(new BrainError(`Could not start Claude Code (${config.bin}): ${err.message}`)); });
    child.on('close', (code) => {
      done();
      if (result && !result.is_error && result.structured_output && typeof result.structured_output === 'object') return resolve(result.structured_output);
      const why = (result?.is_error && result.result) || stderr.trim().split('\n').pop() || `exit code ${code}`;
      reject(new BrainError(`Claude Code could not answer this turn: ${String(why).slice(0, 300)}`));
    });
    child.stdin.end(prompt);
  });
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
    if (config.provider === 'claude-code') return thinkViaClaudeCode(config, { system, prompt, schema, effort, onText });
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
    if (config.provider === 'claude-code') return; // no shared prompt cache to warm across runs we start
    try {
      await think({ system, prompt: 'Reply with an empty object.', schema: { type: 'object', properties: {}, additionalProperties: false }, maxTokens: 64 });
    } catch { /* warming is an optimisation; a failure here costs only speed */ }
  }

  return { think, warm, config };
}
