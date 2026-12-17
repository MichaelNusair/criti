#!/usr/bin/env node
/**
 * criti — explain the PR out loud before you merge it.
 *
 *   criti serve [--port 8787] [--host 127.0.0.1]   start the engine and print the link
 *   criti token                                    print the link again
 */
import { parseArgs } from 'node:util';
import { createBrain, brainConfig } from '../src/brain.js';
import { startServer, loadToken } from '../src/server.js';
import { voiceProvider, checkVoice } from '../src/voice.js';
import { critiHome } from '../src/paths.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Keys you want every run to have (OPENAI_API_KEY, …) can live in ~/.criti/env.
// Variables already set in the environment win.
const envFile = join(critiHome(), 'env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: 'string', default: process.env.CRITI_PORT || '8787' },
    host: { type: 'string', default: process.env.CRITI_HOST || '127.0.0.1' },
    help: { type: 'boolean', short: 'h' },
  },
});

const command = positionals[0] || 'serve';
const link = (port, token) => {
  const base = (process.env.CRITI_PUBLIC_URL || `http://127.0.0.1:${port}/`).replace(/\/?$/, '/');
  return `${base}#token=${token}`;
};

if (values.help || !['serve', 'token'].includes(command)) {
  console.log(`criti — explain the PR out loud before you merge it.

  criti serve [--port 8787] [--host 127.0.0.1]   start, and print the link to open
  criti token                                    print the link again

Environment:
  OPENAI_API_KEY         the voice (or AZURE_REALTIME_ENDPOINT/_KEY/_DEPLOYMENT)
  ANTHROPIC_API_KEY      the brain via the API (default: Claude Code's own login),
                         or CLAUDE_CODE_USE_BEDROCK=1 for Bedrock
  CRITI_HOME             where sessions, verdicts and your profile live (~/.criti)
  CRITI_PUBLIC_URL       the address to print, if you reach criti through a proxy
  CRITI_REPOS            colon-separated directories holding local checkouts

Any of these can also go in \$CRITI_HOME/env, one NAME=value per line.`);
  process.exit(values.help ? 0 : 1);
}

if (command === 'token') {
  console.log(link(values.port, await loadToken()));
  process.exit(0);
}

const brain = createBrain(brainConfig());
const voice = voiceProvider();
const voiceCheck = await checkVoice(voice);
const { port, token } = await startServer({ port: Number(values.port), host: values.host, brain, voiceCheck });
console.log(`criti is listening on ${values.host}:${port}
  brain: Claude (${brain.config.provider}, ${brain.config.model})
  voice: ${voice && voiceCheck.ok ? `${voice.kind} ${voice.model}` : voiceCheck.reason}
  home:  ${critiHome()}

Open: ${link(port, token)}`);
if (values.host !== '127.0.0.1' && values.host !== 'localhost') {
  console.log(`\nWarning: listening on ${values.host}, not localhost. The token is the only thing protecting it.`);
}
