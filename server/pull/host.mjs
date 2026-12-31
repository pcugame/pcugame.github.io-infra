// Installed separately from the per-release checkout, under the rootless
// deployment account. The unit and operator-snapshot share a host flock.
import { createPrivateKey } from 'node:crypto';
import {
  closeSync, constants, fsyncSync, fstatSync, lstatSync, mkdirSync, openSync,
  readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { apply, pullImage, runStage } from './apply.mjs';
import { checkoutControls, confirmActive, discover, waitForPages } from './control.mjs';
import { github, requestFor, signedStatus, verifiedPhase } from './protocol.mjs';

function privateFile(path) {
  const fd = openSync(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1 || (info.mode & 0o077)) {
      throw new Error('Expected private, owner-only production credential');
    }
    return readFileSync(fd, 'utf8').trim();
  } finally { closeSync(fd); }
}

function present(path) {
  try { lstatSync(path); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function sync(path) {
  const fd = openSync(path, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function save(file, data) {
  const temporary = file + '.tmp-' + process.pid;
  writeFileSync(temporary, JSON.stringify(data) + '\n', { flag: 'wx', mode: 0o600 });
  sync(temporary);
  renameSync(temporary, file);
  sync(dirname(file));
}

export async function handle({ run, request }, {
  deployDir, confirm, report, waitPages, pull, smokeUrl,
  checkout = checkoutControls, execute = runStage,
}) {
  const root = join(deployDir, 'pull-state');
  const active = join(root, 'active');
  const latest = join(root, 'latest.json');
  const attempt = join(root, request.key);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (present(active)) throw new Error('Unresolved host attempt. Inspect pull-state/active before continuing.');
  if (present(latest)) {
    const previous = JSON.parse(readFileSync(latest, 'utf8'));
    // A GitHub re-run must not reapply an operation the host has already begun.
    if (!Number.isSafeInteger(previous.number) || previous.number >= run.run_number) {
      throw new Error('Stale or already claimed run. Use a fresh dispatch after checking the receipt.');
    }
  }
  if (request.operation !== 'forward-fix' && present(join(deployDir, 'cutover-state/mutation-drained'))) {
    throw new Error('Production is in maintenance');
  }
  await confirm();
  mkdirSync(attempt, { mode: 0o700 });
  const receipt = { ...request, number: run.run_number, started: new Date().toISOString() };
  const record = (stage, result = 'running') => {
    receipt.stage = stage;
    receipt.result = result;
    receipt.updated = new Date().toISOString();
    save(join(attempt, 'receipt.json'), receipt);
    console.log(`production ${request.key} ${request.operation} ${stage} ${result}`);
  };
  const clear = () => { unlinkSync(active); sync(root); };
  save(active, receipt);
  save(latest, receipt);
  let mutationPossible = false;
  let result;
  try {
    record('accepted');
    await report('accepted');
    record('checkout');
    const path = join(attempt, 'controls');
    mkdirSync(path, { mode: 0o700 });
    const directory = checkout(request.source, path);
    if (request.image) {
      record('pull');
      pull(request.image);
    }
    const stage = name => {
      record(name);
      if (['backup', 'forward-fix', 'enable-build-review'].includes(name)) mutationPossible = true;
      execute(name, { request, directory, deployDir, smokeUrl });
    };
    result = await apply(request.operation, { stage, confirm, report, waitPages });
  } catch (error) {
    record(receipt.stage, 'failed');
    if (!mutationPossible) clear();
    await report('failed');
    throw error;
  }
  // A lost final status must never cause another execution of this attempt.
  record(receipt.stage, result);
  clear();
  await report(result);
}

async function main(mode) {
  if (!['poll', 'check'].includes(mode)) throw new Error('Expected poll or check');
  process.umask(0o077);
  const deployDir = process.env.DEPLOY_DIR || '/srv/graduationproject_v2';
  const config = join(process.env.HOME, '.config/pcu-release');
  const credential = join(config, 'github.token');
  const token = present(credential) ? privateFile(credential) : '';
  const username = token ? privateFile(join(config, 'ghcr.user')) : undefined;
  const privateKey = createPrivateKey(privateFile(join(config, 'receipt.key')));
  const smoke = join(config, 'smoke-url');
  const probe = requestFor({ operation: 'check-pull', image: '', source: '0'.repeat(40), key: '1-1' });
  if ((token && !/^[A-Za-z0-9-]+$/.test(username)) || verifiedPhase(probe, [signedStatus(probe, 'complete', privateKey)]) !== 'complete') {
    throw new Error('Production receipt key or registry user mismatch');
  }
  const api = github(token);
  const work = await discover(api);
  if (mode === 'check') {
    console.log(`Host key and workflow lookup verified. No request executed. Credential present: ${!!token}. Waiting request: ${work?.request.key ?? 'none'}`);
    return;
  }
  if (!work) return;
  if (!token) throw new Error('Missing github.token. No operation can be accepted.');
  const { run, request } = work;
  await handle(work, {
    deployDir, smokeUrl: present(smoke) ? privateFile(smoke) : undefined,
    confirm: () => confirmActive(run, api),
    report: phase => api('/statuses/' + request.source, signedStatus(request, phase, privateKey)),
    waitPages: mode => waitForPages(run, api, mode),
    pull: image => pullImage(image, username, token),
  });
}

// systemd starts the CLI through the atomic "current" symlink. Node resolves
// it for import.meta.url but keeps the supplied path in argv.
const entry = process.argv[1];
if (entry && entry !== '-' && (import.meta.url === pathToFileURL(entry).href
    || import.meta.url === pathToFileURL(realpathSync(entry)).href)) {
  main(process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1; });
}
