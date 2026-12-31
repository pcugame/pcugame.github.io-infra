// The installed listener recognizes one manual workflow, one active attempt
// and three explicit handoffs. It never searches earlier successful builds.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { CONTROL_REPOSITORY as repo, CONTROL_DEFAULT_BRANCH as branch } from '../verify-github-release-boundaries.mjs';
import { publicKey, readRequest, workflow } from './protocol.mjs';

const controls = [
  'deploy.sh', 'deploy', 'quadlet', 'ip-ban-audit.sh', 'release-db-snapshot.sh',
  'release-orchestrate.sh', 'release-recovery.mjs', 'release-smoke-target.mjs',
  'smoke-data-plane.mjs', 'pull/receipt.pub',
];
const steps = {
  start: ['Publish production request', 'Wait for production host'],
  smoke: ['Publish exact release web after runtime health', 'Wait for final release smoke'],
  recovery: ['Restore Pages before pre-migration recovery', 'Wait for recovery report'],
};

function validRun(run) {
  return run?.event === 'workflow_dispatch' && run.status === 'in_progress' && run.conclusion === null
    && run.path === '.github/workflows/' + workflow && run.head_branch === branch
    && run.repository?.full_name === repo && run.head_repository?.full_name === repo
    && Number.isSafeInteger(run.repository.id) && run.head_repository.id === run.repository.id
    && [run.id, run.run_attempt, run.run_number].every(n => Number.isSafeInteger(n) && n > 0)
    && /^[a-f0-9]{40}$/.test(run.head_sha);
}

async function handoff(run, api, mode) {
  const { jobs } = await api(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
  const matches = jobs.filter(job => job.name === 'cutover' && job.run_id === run.id
    && job.run_attempt === run.run_attempt && job.head_sha === run.head_sha && job.head_branch === branch);
  if (!matches.length) return false;
  const [job] = matches;
  if (matches.length !== 1) throw new Error('Ambiguous production job');
  if (job.status === 'completed' && mode !== 'start') throw new Error('Production job ended');
  if (job.status !== 'in_progress') return false;
  const [done, waiting] = steps[mode];
  return job.steps.some(step => step.name === done && step.status === 'completed' && step.conclusion === 'success')
    && job.steps.some(step => step.name === waiting && step.status === 'in_progress');
}

export async function discover(api, now = Date.now()) {
  const { workflow_runs: runs } = await api(`/actions/workflows/${workflow}/runs?branch=${branch}&event=workflow_dispatch&status=in_progress&per_page=10`);
  if (!runs.length) return null;
  if (runs.length !== 1 || !validRun(runs[0])) throw new Error('Unexpected production workflow identity or concurrency');
  const [run] = runs;
  if (!await handoff(run, api, 'start')) return null;
  const { artifacts, total_count } = await api(`/actions/runs/${run.id}/artifacts?per_page=100`);
  if (artifacts.length !== total_count) throw new Error('Incomplete production request listing');
  const request = readRequest(run, artifacts, now);
  return request && { run, request };
}

export async function confirmActive(run, api) {
  const current = await api('/actions/runs/' + run.id);
  if (!validRun(current) || current.id !== run.id || current.run_attempt !== run.run_attempt
      || current.run_number !== run.run_number || current.head_sha !== run.head_sha
      || !await handoff(run, api, 'start')) throw new Error('Production attempt is no longer waiting');
  const repository = await api('');
  const master = await api('/branches/' + branch);
  if (repository.full_name !== repo || repository.id !== run.repository.id || repository.archived !== false
      || repository.default_branch !== branch || master.name !== branch || master.commit?.sha !== run.head_sha) {
    throw new Error('Production source is no longer the current default branch');
  }
}

export async function waitForPages(run, api, mode, pause = sleep) {
  if (!['smoke', 'recovery'].includes(mode)) throw new Error('Unexpected Pages boundary');
  for (let attempt = 0; attempt < 90; attempt++) {
    const current = await api('/actions/runs/' + run.id);
    if (!validRun(current) || current.id !== run.id || current.run_attempt !== run.run_attempt
        || current.head_sha !== run.head_sha) throw new Error('Production attempt ended during Pages handoff');
    if (await handoff(run, api, mode)) return;
    await pause(10000);
  }
  throw new Error('Pages handoff timed out');
}

// Use a fresh, private directory for every run. Do not overwrite the active
// controls, runtime env, deployed units, or the independently installed listener.
export function checkoutControls(source, path, exec = execFileSync) {
  const git = (...args) => exec('git', args, {
    cwd: path, timeout: 120000, encoding: 'utf8',
    env: { PATH: process.env.PATH, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  }).trim();
  git('clone', '--quiet', '--no-tags', '--no-checkout', '--single-branch', '--depth=1', '--filter=blob:none',
    '--branch', branch, `https://github.com/${repo}.git`, '.');
  if (git('rev-parse', 'HEAD') !== source) throw new Error('Fetched master differs from release source');
  const paths = controls.map(name => 'server/' + name);
  const entries = git('ls-tree', '-r', 'HEAD', '--', ...paths).split('\n');
  if (entries.some(entry => !/^100(644|755) blob /.test(entry))) throw new Error('Unsafe release control file');
  // A path-by-path restore of a partial clone fetches one pack per file.
  // Sparse checkout batches the selected blobs into a single request.
  git('sparse-checkout', 'set', '--no-cone', ...paths.map(name => '/' + name));
  git('checkout', '--quiet', '--detach', 'HEAD');
  const directory = join(path, 'server');
  if (!readFileSync(join(directory, 'pull/receipt.pub')).equals(publicKey)) {
    throw new Error('Update the installed production receipt key before dispatch');
  }
  return directory;
}
