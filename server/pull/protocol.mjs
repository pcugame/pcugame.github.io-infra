// Only non-secret identity travels through Actions. The host reads artifact
// metadata, never an archive, executable, URL or shell command from the runner.
import { sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { validateManifest } from '../resolve-release-image.mjs';
import { CONTROL_REPOSITORY as repo } from '../verify-github-release-boundaries.mjs';

export const publicKey = readFileSync(new URL('./receipt.pub', import.meta.url));
export const workflow = 'release-api-cutover.yml';
export const prefix = 'pcu-pull-v2-';
const states = {
  accepted: 'pending', healthy: 'pending', recoverable: 'pending',
  complete: 'success', failed: 'failure', recovered: 'failure',
};

export function requestFor({ source, key, operation, image }) {
  if (!/^[a-f0-9]{40}$/.test(source) || !/^[1-9]\d*-[1-9]\d*$/.test(key)) {
    throw new Error('Invalid production source or attempt');
  }
  if (operation === 'release' || operation === 'forward-fix') {
    validateManifest({ source_sha: source, image }, source);
  } else if (!['snapshot', 'enable-build-review', 'check-pull'].includes(operation) || image !== '') {
    throw new Error('Invalid pull operation or unexpected image');
  }
  const name = `${prefix}${key}-${operation}-${image ? image.split(':').at(-1) : 'none'}`;
  return { source, key, operation, image, name };
}

export function readRequest(run, artifacts, now = Date.now()) {
  const key = `${run.id}-${run.run_attempt}`;
  const start = prefix + key + '-';
  const matches = artifacts.filter(item => item.name.startsWith(start));
  if (!matches.length) return null; // building, awaiting approval or prepare-transfer
  const [{ name, expired, created_at, workflow_run: origin }] = matches;
  const age = now - Date.parse(created_at);
  if (matches.length !== 1 || expired !== false || !Number.isFinite(age) || age < -60000 || age > 10 * 60000
      || origin?.id !== run.id || origin.head_branch !== 'master' || origin.head_sha !== run.head_sha
      || origin.repository_id !== run.repository.id || origin.head_repository_id !== run.repository.id) {
    throw new Error('Ambiguous, stale or unrelated production request');
  }
  const fields = name.slice(start.length).match(/^([a-z-]+)-(none|[a-f0-9]{64})$/);
  if (!fields) throw new Error('Malformed production request');
  const [, operation, digest] = fields;
  const image = digest === 'none' ? '' : 'ghcr.io/pcugame/pcu-graduationproject-v2-api-public@sha256:' + digest;
  const request = requestFor({ source: run.head_sha, key, operation, image });
  if (request.name !== name) throw new Error('Unexpected production request name');
  return request;
}

// Commit statuses can also be written by other collaborators. Only the host
// holding the dedicated Ed25519 key can authorize Pages or report completion.
function message(request, phase) {
  return Buffer.from([repo, workflow, request.name, request.source, phase].join('\n'));
}

export function signedStatus(request, phase, privateKey) {
  if (!Object.hasOwn(states, phase)) throw new Error('Invalid host result');
  const signature = sign(null, message(request, phase), privateKey).toString('base64url');
  return {
    context: 'pcu/production/' + request.key,
    state: states[phase],
    description: phase + ' ' + signature,
    target_url: `https://github.com/${repo}/actions/runs/${request.key.split('-')[0]}`,
  };
}

export function verifiedPhase(request, statuses, key = publicKey) {
  for (const { context, state, description } of statuses) {
    if (context !== 'pcu/production/' + request.key) continue;
    const parts = description?.match(/^([a-z]+) ([A-Za-z0-9_-]{86})$/);
    if (!parts || !Object.hasOwn(states, parts[1]) || state !== states[parts[1]]) continue;
    if (verify(null, message(request, parts[1]), key, Buffer.from(parts[2], 'base64url'))) return parts[1];
  }
  return null;
}

export function github(token, fetchImpl = fetch, pause = sleep) {
  const request = githubApi(token, fetchImpl, pause);
  return (path, status) => request('/repos/' + repo + path, status);
}

export function githubApi(token, fetchImpl = fetch, pause = sleep) {
  return async (path, body) => {
    if (body && !token) throw new Error('Missing production status credential');
    const options = {
      headers: {
        Accept: 'application/vnd.github+json', ...(token && { Authorization: 'Bearer ' + token }),
        ...(body && { 'Content-Type': 'application/json' }),
        'User-Agent': 'pcu-production-pull', 'X-GitHub-Api-Version': '2022-11-28',
      },
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
      redirect: 'error',
    };
    // Bounded retries cover identity lookups, short-lived grants and delivery
    // of the same signed receipt. Never repeat a deployment operation.
    for (let attempt = 0; ; attempt++) {
      let response;
      try {
        response = await fetchImpl(`https://api.github.com${path}`,
          { ...options, signal: AbortSignal.timeout(15000) });
        if (response.ok) return await response.json();
      } catch {
        if (attempt === 2) throw new Error(`GitHub ${path} unavailable`);
        response = undefined;
      }
      if (response && (attempt === 2 || response.status < 500)) {
        throw new Error(`GitHub ${path} returned HTTP ${response.status}`);
      }
      await pause(2000 * (attempt + 1));
    }
  };
}
