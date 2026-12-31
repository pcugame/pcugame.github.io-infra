import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { waitForHost } from './pull/actions.mjs';
import { apply, pullImage } from './pull/apply.mjs';
import { checkoutControls, confirmActive, discover, waitForPages } from './pull/control.mjs';
import { handle } from './pull/host.mjs';
import { github, publicKey, readRequest, requestFor, signedStatus, verifiedPhase } from './pull/protocol.mjs';

const repo = { full_name: 'pcugame/pcugame.github.io-infra', id: 42 };
const source = 'a'.repeat(40), digest = 'b'.repeat(64);
const image = 'ghcr.io/pcugame/pcu-graduationproject-v2-api-public@sha256:' + digest;
const key = '234-2';
const run = {
  path: '.github/workflows/release-api-cutover.yml', id: 234, run_number: 67, run_attempt: 2,
  status: 'in_progress', conclusion: null, event: 'workflow_dispatch', head_branch: 'master',
  head_sha: source, repository: repo, head_repository: repo,
};
// A literal, independently constructed fixture. Do not generate the host's
// expected request with the runner serializer.
const request = { key, source, operation: 'release', image, name: 'pcu-pull-v2-234-2-release-' + digest };
const artifact = {
  name: request.name, created_at: '2026-12-30T12:00:00Z', expired: false,
  workflow_run: { id: 234, head_sha: source, head_branch: 'master', head_repository_id: 42, repository_id: 42 },
};
const now = Date.parse('2026-12-30T12:01:00Z');
const job = {
  run_id: 234, run_attempt: 2, name: 'cutover', head_sha: source, head_branch: 'master', status: 'in_progress',
  steps: [
    { name: 'Publish production request', status: 'completed', conclusion: 'success' },
    { name: 'Wait for production host', status: 'in_progress' },
  ],
};
const runsPath = '/actions/workflows/release-api-cutover.yml/runs?branch=master&event=workflow_dispatch&status=in_progress&per_page=10';
const jobsPath = '/actions/runs/234/attempts/2/jobs?per_page=100';
const runPath = '/actions/runs/234';
const artifactsPath = '/actions/runs/234/artifacts?per_page=100';
function api(overrides = {}) {
  const responses = {
    [runsPath]: { workflow_runs: [run] }, [jobsPath]: { jobs: [job] }, [runPath]: run,
    [artifactsPath]: { total_count: 1, artifacts: [artifact] },
    '': { ...repo, archived: false, default_branch: 'master' },
    '/branches/master': { name: 'master', commit: { sha: source } }, ...overrides,
  };
  return async path => {
    assert.ok(Object.hasOwn(responses, path), path);
    return responses[path];
  };
}

function temporary(t) {
  const path = mkdtempSync(join(tmpdir(), 'pcu-pull-test-'));
  t.after(() => rmSync(path, { force: true, recursive: true }));
  return path;
}

test('the hosted request contains only a literal operation and pinned identity', t => {
  const dir = temporary(t);
  const output = join(dir, 'output');
  execFileSync(process.execPath, ['server/pull/actions.mjs', 'request'], { env: {
    ...process.env, RUNNER_TEMP: dir, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(dir, 'summary'),
    GITHUB_RUN_ID: '234', GITHUB_RUN_ATTEMPT: '2', GITHUB_SHA: source, FINAL_IMAGE: image,
    RELEASE_OPERATION: 'release', PAGES_DEPLOY_TOKEN: 'not-an-artifact', GH_TOKEN: 'secret',
  } });
  assert.equal(readFileSync(output, 'utf8'), 'name=' + request.name + '\n');
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'production-request.json'))), request);
  for (const bad of [{ key: '0-1' }, { source: 'master' }, { image: 'latest' }, { image: '' },
    { image: image.replace('pcugame/', 'attacker/') }, { operation: 'snapshot' },
    { operation: 'check-pull' }, { operation: 'enable-build-review' }, { operation: 'prepare-transfer', image: '' },
    { operation: 'migrate', image: '' }]) assert.throws(() => requestFor({ ...request, ...bad }));
});

test('only the gated, waiting job in the exact active production attempt is eligible', async () => {
  assert.deepEqual(await discover(api(), now), { run, request });
  await confirmActive(run, api());
  assert.equal(await discover(api({ [runsPath]: { workflow_runs: [] } })), null);
  for (const patch of [{ event: 'pull_request' }, { event: 'push' }, { head_branch: 'test' },
    { head_repository: { ...repo, id: 123 } }, { repository: { ...repo, full_name: 'other/repo' } },
    { path: '.github/workflows/deploy-api.yml' }, { status: 'completed' }, { conclusion: 'cancelled' },
    { head_sha: 'master' }, { run_number: undefined }]) {
    await assert.rejects(discover(api({ [runsPath]: { workflow_runs: [{ ...run, ...patch }] } }), now));
  }
  await assert.rejects(discover(api({ [runsPath]: { workflow_runs: [run, run] } }), now));
  for (const patch of [{ name: 'prepare_transfer' }, { run_attempt: 1 }, { status: 'waiting' },
    { status: 'completed' }, { steps: [job.steps[1]] }, { steps: [job.steps[0]] },
    { steps: [{ ...job.steps[0], conclusion: 'failure' }, job.steps[1]] }]) {
    assert.equal(await discover(api({ [jobsPath]: { jobs: [{ ...job, ...patch }] } }), now), null);
  }
  for (const change of [
    { [runPath]: { ...run, status: 'cancelled' } }, { [runPath]: { ...run, run_attempt: 3 } },
    { [jobsPath]: { jobs: [] } }, { '': { ...repo, archived: true, default_branch: 'master' } },
    { '': { ...repo, archived: false, default_branch: 'other' } },
    { '/branches/master': { name: 'master', commit: { sha: 'd'.repeat(40) } } },
  ]) await assert.rejects(confirmActive(run, api(change)));
});

test('expired, ambiguous, stale and unrelated metadata cannot select a command or an older attempt', async () => {
  assert.equal(readRequest(run, [{ ...artifact, name: request.name.replace('234-2', '234-1') }], now), null);
  assert.throws(() => readRequest(run, [artifact, artifact], now));
  await assert.rejects(discover(api({ [artifactsPath]: { total_count: 2, artifacts: [artifact] } }), now));
  for (const bad of [{ expired: true }, { created_at: '2022-01-01T00:00:00Z' }, { created_at: 'bad' },
    { created_at: '2027-01-01T00:00:00Z' }, { name: request.name.replace(digest, 'none') },
    { name: request.name.replace(digest, '../outside') }, { name: request.name.replace('release', 'snapshot') },
    { name: request.name.replace('release', 'down') }, { workflow_run: null },
    ...[{ id: 999 }, { head_sha: 'd'.repeat(40) }, { head_branch: 'topic' }, { head_repository_id: 101 },
      { repository_id: 101 }].map(other => ({ workflow_run: { ...artifact.workflow_run, ...other } }))]) {
    assert.throws(() => readRequest(run, [{ ...artifact, ...bad }], now));
  }
  for (const op of ['snapshot', 'enable-build-review', 'check-pull']) {
    const name = 'pcu-pull-v2-234-2-' + op + '-none';
    assert.deepEqual(readRequest(run, [{ ...artifact, name }], now), { ...request, name, operation: op, image: '' });
  }
});

test('Pages success is tied to this exact run, attempt and subsequent waiting step', async () => {
  for (const [mode, completed, waiting] of [
    ['smoke', 'Publish exact release web after runtime health', 'Wait for final release smoke'],
    ['recovery', 'Restore Pages before pre-migration recovery', 'Wait for recovery report'],
  ]) {
    const jobs = [{ ...job, steps: [{ ...job.steps[0], name: completed }, { ...job.steps[1], name: waiting }] }];
    await waitForPages(run, api({ [jobsPath]: { jobs } }), mode);
    for (const override of [
      { [runPath]: { ...run, run_attempt: 3 } }, { [runPath]: { ...run, status: 'completed' } },
      { [jobsPath]: { jobs: [{ ...jobs[0], run_attempt: 1 }] } },
      { [jobsPath]: { jobs: [{ ...jobs[0], steps: [jobs[0].steps[1]] }] } },
      { [jobsPath]: { jobs: [{ ...jobs[0], steps: [{ ...jobs[0].steps[0], conclusion: 'failure' }, jobs[0].steps[1]] }] } },
    ]) await assert.rejects(waitForPages(run, api(override), mode, async () => {}));
  }
});

test('status delivery does not trust a collaborator, a matching label, or another signed attempt', async () => {
  const pair = generateKeyPairSync('ed25519');
  const receipt = signedStatus(request, 'healthy', pair.privateKey);
  assert.equal(verifiedPhase(request, [receipt], pair.publicKey), 'healthy');
  assert.equal(verifiedPhase(request, [receipt], publicKey), null);
  for (const bad of [{ state: 'success' }, { description: receipt.description.replace('healthy', 'recoverable') },
    { context: 'pcu/production/234-1' }, { description: 'healthy ' + 'A'.repeat(86) }]) {
    assert.equal(verifiedPhase(request, [{ ...receipt, ...bad }], pair.publicKey), null);
  }
  for (const bad of [{ key: '234-3' }, { source: 'd'.repeat(40) }, { operation: 'forward-fix' },
    { image: image.replace(digest, 'c'.repeat(64)) }]) {
    assert.equal(verifiedPhase(requestFor({ ...request, ...bad }), [receipt], pair.publicKey), null);
  }
  let time = 0;
  const clock = { key: pair.publicKey, now: () => time, pause: async ms => { time += ms; } };
  const result = await waitForHost(request, 'start', async path => {
    assert.equal(path, '/commits/' + source + '/statuses?per_page=100');
    if (time === 0) throw new Error('fixture timeout');
    if (time === 10000) return [signedStatus(request, 'accepted', pair.privateKey)];
    if (time < 620000) return [];
    return [receipt];
  }, clock);
  assert.equal(result, 'healthy');
  for (const status of ['recovered', 'failed']) {
    await assert.rejects(waitForHost(request, 'start', async () => [signedStatus(request, status, pair.privateKey)], clock), /Inspect/);
  }
  await assert.rejects(waitForHost(request, 'start', async () => [], clock), /No verified host result/);
  await assert.rejects(waitForHost(request, 'smoke', async () => [receipt], clock), /No verified host result/);
  assert.equal(await waitForHost(request, 'smoke', async () => [signedStatus(request, 'complete', pair.privateKey)], clock), 'complete');
});

test('only GitHub receives the status credential, redirects and failed requests stop the caller', async () => {
  const calls = [];
  const query = github('fixture-token', async (url, options) => {
    calls.push({ url, options });
    return { ok: false, status: 403 };
  });
  await assert.rejects(query('/statuses/' + source, { state: 'failure' }), /HTTP 403/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.github.com/repos/pcugame/pcugame.github.io-infra/statuses/' + source);
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer fixture-token');
  await assert.rejects(github('', () => assert.fail())('/statuses/' + source, {}), /credential/);
});

test('temporary GitHub errors repeat only identical signed receipt delivery, with a bounded wait', async () => {
  const pair = generateKeyPairSync('ed25519');
  const status = signedStatus(request, 'healthy', pair.privateKey);
  const posts = [], delays = [];
  const send = github('test', async (_, options) => {
    posts.push(options.body);
    if (posts.length === 1) throw new Error('connection reset');
    if (posts.length === 2) return { ok: false, status: 503 };
    return { ok: true, json: () => ({ id: 42 }) };
  }, async delay => delays.push(delay));
  assert.deepEqual(await send('/statuses/' + source, status), { id: 42 });
  assert.deepEqual(posts, Array(3).fill(JSON.stringify(status)));
  assert.deepEqual(delays, [2000, 4000]);
  let reads = 0;
  const offline = github('test', async () => { reads++; throw new Error('network down'); }, async () => {});
  await assert.rejects(offline('/actions/runs/123'), /unavailable/);
  assert.equal(reads, 3);
});

function simulate(fail = '', operation = 'release', marker = false) {
  const events = [];
  const step = name => {
    events.push(name);
    if (name === fail || (name === 'assert-pre-migration' && marker)) throw new Error('stop at ' + name);
  };
  const call = () => apply(operation, {
    stage: step, confirm: () => step('confirm'), report: step,
    waitPages: mode => step('pages-' + mode),
  });
  return { events, call };
}

test('the same order as the existing cutover, with no automatic retry across any failed gate', async () => {
  const order = ['preflight', 'confirm', 'backup', 'migrate', 'activate', 'health', 'healthy', 'pages-smoke', 'smoke'];
  const ok = simulate();
  assert.equal(await ok.call(), 'complete');
  assert.deepEqual(ok.events, order);
  for (const stop of order) {
    const failure = simulate(stop, 'release', true);
    await assert.rejects(failure.call());
    const expected = order.slice(0, order.indexOf(stop) + 1);
    if (stop === 'backup' || stop === 'migrate') expected.push('assert-pre-migration');
    assert.deepEqual(failure.events, expected);
  }
  for (const operation of ['check-pull', 'snapshot', 'forward-fix', 'enable-build-review']) {
    const f = simulate('', operation);
    assert.equal(await f.call(), 'complete');
    assert.deepEqual(f.events, operation === 'check-pull' ? [] : ['confirm', operation]);
  }
  await assert.rejects(simulate('', 'prepare-transfer').call(), /Unsupported/);
});

test('only a confirmed pre-migration boundary followed by verified Pages permits runtime recovery', async () => {
  const f = simulate('migrate');
  assert.equal(await f.call(), 'recovered');
  assert.deepEqual(f.events, ['preflight', 'confirm', 'backup', 'migrate',
    'assert-pre-migration', 'recoverable', 'pages-recovery', 'recover']);
  const stages = [];
  await assert.rejects(apply('release', {
    stage(name) { stages.push(name); if (name === 'backup') throw new Error('backup failed'); },
    confirm: () => {}, report: phase => assert.equal(phase, 'recoverable'),
    waitPages() { throw new Error('Pages changed'); },
  }), /Pages changed/);
  assert.deepEqual(stages, ['preflight', 'backup', 'assert-pre-migration']);
});

test('public pull uses an empty auth file and never retries or passes a token to Podman', () => {
  assert.deepEqual(JSON.parse(readFileSync('server/deploy/anonymous.json')), { auths: {} });
  const events = [];
  assert.throws(() => pullImage(image, '/reviewed', (command, args, options) => {
    events.push(command);
    assert.deepEqual(args.map(a => a.replaceAll('\\', '/')), ['--kill-after=30s', '60m', 'podman', 'pull',
      '--authfile', '/reviewed/deploy/anonymous.json', '--tls-verify=true', '--quiet', image]);
    assert.deepEqual(Object.keys(options.env).sort(), ['HOME', 'PATH', 'XDG_RUNTIME_DIR']);
    assert.equal(options.stdio[0], 'ignore');
    assert.equal(options.input, undefined);
    throw new Error('network failure');
  }), /network failure/);
  assert.deepEqual(events, ['timeout']);
});

test('the old private repository and its requests cannot authorize a public release', () => {
  const old = image.replace('-public@', '@');
  assert.throws(() => requestFor({ ...request, image: old }), /immutable image/);
  const previous = { ...artifact, name: 'pcu-pull-v1-234-2-release-' + digest };
  assert.equal(readRequest(run, [previous], now), null);
});

test('checkout refuses a moved branch or symlinks before materializing any files', t => {
  const root = temporary(t);
  for (const moved of [false, true]) {
    const git = (cmd, args, { env }) => {
      assert.equal(cmd, 'git');
      assert.equal(env.GIT_TERMINAL_PROMPT, '0');
      assert.equal(env.GH_TOKEN, undefined);
      if (args[0] === 'clone') {
        assert.deepEqual(args.slice(-4), ['--branch', 'master', 'https://github.com/pcugame/pcugame.github.io-infra.git', '.']);
        return '';
      }
      if (args[0] === 'rev-parse') return moved ? 'c'.repeat(40) : source;
      if (args[0] === 'ls-tree') return '120000 blob ' + 'f'.repeat(40) + '\tserver/deploy.sh';
      assert.fail('Unverified checkout executed');
    };
    assert.throws(() => checkoutControls(source, root, git), moved ? /differs/ : /Unsafe/);
  }
});

const posix = { skip: process.platform === 'win32' && 'Git permissions and directory fsync require POSIX' };

function linkInstallation(home, receipt = publicKey) {
  const installed = join(home, 'release');
  mkdirSync(join(installed, 'server/pull'), { recursive: true });
  for (const path of ['pull/host.mjs', 'pull/apply.mjs', 'pull/protocol.mjs', 'pull/control.mjs', 'pull/github-app.mjs',
    'verify-github-release-boundaries.mjs', 'resolve-release-image.mjs']) {
    copyFileSync(join('server', path), join(installed, 'server', path));
  }
  writeFileSync(join(installed, 'server/pull/receipt.pub'), receipt);
  symlinkSync(installed, join(home, 'current'), 'junction');
  return join(home, 'current/server/pull/host.mjs');
}

test('the installed current link invokes the host CLI rather than silently exiting', t => {
  const entry = linkInstallation(temporary(t));
  const result = spawnSync(process.execPath, [entry, 'invalid'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Expected poll or check/);
});

test('both check and timer poll query the workflow through a symlinked installation', posix, t => {
  const home = temporary(t);
  const pair = generateKeyPairSync('ed25519');
  const config = join(home, '.config/pcu-release');
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, 'receipt.key'), pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const entry = linkInstallation(home, pair.publicKey.export({ type: 'spki', format: 'pem' }));
  const env = { HOME: home, PATH: process.env.PATH, DEPLOY_DIR: home };
  // Even a leftover credential must not make a personal token a fallback.
  writeFileSync(join(config, 'github.token'), 'legacy', { mode: 0o600 });
  const missing = spawnSync(process.execPath, [entry, 'check'], { encoding: 'utf8', env });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /app.json/);
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  writeFileSync(join(config, 'app.json'), JSON.stringify({ id: 99, pem: pem.toString() }), { mode: 0o600 });
  const mock = join(home, 'offline.mjs');
  writeFileSync(mock, `globalThis.fetch = async (url, options) => {
    const permissions = { actions: 'read', contents: 'read', statuses: 'write' };
    const ok = data => ({ ok: true, json: () => data });
    if (url === 'https://api.github.com/app') {
      return ok({ id: 99, owner: { login: 'pcugame' }, permissions });
    }
    if (url === 'https://api.github.com/repos/pcugame/pcugame.github.io-infra/installation') {
      return ok({ id: 731, app_id: 99, account: { login: 'pcugame' }, repository_selection: 'selected', permissions });
    }
    if (url === 'https://api.github.com/app/installations/731/access_tokens') {
      return ok({ token: 'app-installation', expires_at: new Date(Date.now() + 3600000).toISOString(),
        repositories: [{ full_name: 'pcugame/pcugame.github.io-infra' }], permissions });
    }
    if (options.method || options.headers.Authorization !== 'Bearer app-installation'
        || url !== 'https://api.github.com/repos/pcugame/pcugame.github.io-infra${runsPath}') throw Error('unexpected request');
    console.log('lookup');
    return { ok: true, json: () => ({ workflow_runs: [] }) };
  };`);
  for (const mode of ['check', 'poll']) {
    const result = execFileSync(process.execPath, ['--import', mock, entry, mode],
      { encoding: 'utf8', env });
    assert.equal(result.split('lookup\n').length, 2);
    if (mode === 'check') assert.match(result, /Host key and workflow lookup verified. GitHub App 99/);
    assert.equal(existsSync(join(home, 'pull-state')), false);
  }
});

test('a real git checkout includes exactly the reviewed controls and leaves local files alone', posix, t => {
  const root = temporary(t);
  const path = join(root, 'checkout');
  mkdirSync(path);
  const master = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const local = (cmd, args, options) => {
    if (args[0] === 'clone') {
      args.splice(args.indexOf('--branch'), 2);
      args[args.length - 2] = process.cwd();
    }
    return execFileSync(cmd, args, options);
  };
  const directory = checkoutControls(master, path, local);
  for (const file of ['deploy.sh', 'deploy/preflight.sh', 'quadlet/wait-network-ready.py', 'ip-ban-audit.sh',
    'release-orchestrate.sh', 'release-db-snapshot.sh', 'release-recovery.mjs', 'release-smoke-target.mjs', 'smoke-data-plane.mjs']) {
    assert.deepEqual(readFileSync(join(directory, file)), readFileSync(join('server', file)));
  }
  for (const name of ['pull/host.mjs', '.env', 'runtime-env', 'backups', 'cutover-state', 'operator-snapshot.mjs', '../.github', '../apps']) {
    assert.equal(existsSync(join(directory, name)), false);
  }
});

function listener(t, failure = '') {
  const deployDir = temporary(t);
  const calls = [];
  const stage = item => {
    calls.push(item);
    if (item === failure) throw new Error('fixture failure ' + item);
  };
  const options = {
    deployDir, confirm: () => stage('confirm'), checkout: () => { stage('checkout'); return 'reviewed'; },
    pull: (input, dir) => { assert.equal(input, image); assert.equal(dir, 'reviewed'); stage('pull'); },
    report: stage, waitPages: mode => stage('pages-' + mode), execute: stage,
  };
  const path = (...parts) => join(deployDir, 'pull-state', ...parts);
  return { deployDir, calls, options, path, receipt: () => JSON.parse(readFileSync(path(key, 'receipt.json'))),
    call: (work = { run, request }) => handle(work, options) };
}

test('claims survive completion and lost final acknowledgement, blocking old runs and reruns', posix, async t => {
  for (const failure of ['', 'complete']) {
    const f = listener(t, failure);
    if (failure) await assert.rejects(f.call(), /fixture failure complete/);
    else await f.call();
    assert.equal(f.receipt().result, 'complete');
    assert.equal(existsSync(f.path('active')), false);
    const initial = [...f.calls];
    await assert.rejects(f.call(), /Stale/);
    await assert.rejects(f.call({ run: { ...run, run_attempt: 3 }, request: { ...request, key: '234-3' } }), /Stale/);
    await assert.rejects(f.call({ run: { ...run, run_number: 12 }, request: { ...request, key: '111-1' } }), /Stale/);
    assert.deepEqual(f.calls, initial);
    assert.equal(initial.filter(name => name === 'migrate').length, 1);
  }
});

test('state is durable before execution, and interruption or a failed activation blocks later requests', posix, async t => {
  const f = listener(t, 'activate');
  const execute = f.options.execute;
  f.options.execute = name => {
    assert.equal(f.receipt().stage, name);
    assert.equal(JSON.parse(readFileSync(f.path('active'))).key, key);
    execute(name);
  };
  await assert.rejects(f.call(), /activate/);
  assert.equal(f.receipt().result, 'failed');
  assert.equal(existsSync(f.path('active')), true);
  assert.ok(!f.calls.includes('healthy'));
  await assert.rejects(f.call({ run: { ...run, run_number: 68 }, request: { ...request, key: '235-1' } }), /Unresolved/);
  const interrupted = listener(t);
  mkdirSync(interrupted.path());
  writeFileSync(interrupted.path('active'), '');
  await assert.rejects(interrupted.call(), /Unresolved/);
  assert.deepEqual(interrupted.calls, []);
});

test('maintenance, cancellation, and a failed download never reach drain', posix, async t => {
  const maintenance = listener(t);
  mkdirSync(join(maintenance.deployDir, 'cutover-state'));
  writeFileSync(join(maintenance.deployDir, 'cutover-state/mutation-drained'), '');
  await assert.rejects(maintenance.call(), /maintenance/);
  assert.deepEqual(maintenance.calls, []);
  for (const failure of ['confirm', 'accepted', 'checkout', 'pull', 'preflight']) {
    const f = listener(t, failure);
    await assert.rejects(f.call(), /fixture failure/);
    assert.equal(existsSync(f.path('active')), false);
    assert.ok(!f.calls.includes('backup'));
  }
  const f = listener(t);
  let count = 0;
  f.options.confirm = () => { if (++count === 2) throw new Error('superseded'); };
  await assert.rejects(f.call(), /superseded/);
  assert.deepEqual(f.calls, ['accepted', 'checkout', 'pull', 'preflight', 'failed']);
});
