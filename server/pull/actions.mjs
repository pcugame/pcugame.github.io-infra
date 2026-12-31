// Runs only on GitHub-hosted runners. GitHub keeps the Pages credential.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { github, requestFor, verifiedPhase } from './protocol.mjs';

export async function waitForHost(request, mode, api, { now = Date.now, pause = sleep, key } = {}) {
  if (!['start', 'smoke', 'recovery'].includes(mode)) throw new Error('Unexpected wait mode');
  const start = now();
  let accepted = mode !== 'start';
  while (now() - start < (accepted ? 310 : 10) * 60000) {
    // Listing is newest first. A transient lookup failure must not cause the
    // runner to abandon a DB operation, or allow publication without proof.
    let statuses;
    try {
      statuses = await api(`/commits/${request.source}/statuses?per_page=100`);
    } catch (error) {
      console.error(error.message);
    }
    const phase = verifiedPhase(request, statuses ?? [], key);
    if (phase === 'failed' || phase === 'recovered') {
      throw new Error(`Production operation ${request.key} ${phase}. Inspect the host receipt.`);
    }
    if (phase === 'accepted' && !accepted) {
      console.log('Production host accepted ' + request.key);
      accepted = true;
    }
    if (mode === 'start' && request.operation === 'release') {
      if (phase === 'healthy' || phase === 'recoverable') return phase;
    } else if (mode !== 'recovery' && phase === 'complete') {
      return phase;
    }
    await pause(10000);
  }
  throw new Error('No verified host result. Inspect the host receipt before dispatching again.');
}

async function main(env, mode) {
  const path = join(env.RUNNER_TEMP, 'production-request.json');
  if (mode === 'request') {
    const request = requestFor({
      source: env.GITHUB_SHA, key: env.GITHUB_RUN_ID + '-' + env.GITHUB_RUN_ATTEMPT,
      operation: env.RELEASE_OPERATION, image: env.FINAL_IMAGE || '',
    });
    writeFileSync(path, JSON.stringify(request) + '\n', { flag: 'wx', mode: 0o600 });
    appendFileSync(env.GITHUB_OUTPUT, 'name=' + request.name + '\n');
    appendFileSync(env.GITHUB_STEP_SUMMARY, `Requested ${request.operation} ${request.key} for ${request.source} ${request.image}\n\n`);
    return;
  }
  const request = requestFor(JSON.parse(readFileSync(path, 'utf8')));
  const result = await waitForHost(request, mode, github(env.GH_TOKEN));
  appendFileSync(env.GITHUB_OUTPUT, 'result=' + result + '\n');
  appendFileSync(env.GITHUB_STEP_SUMMARY, `Verified host receipt for ${request.key} — ${result}\n\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.env, process.argv[2]);
}
