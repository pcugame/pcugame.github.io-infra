#!/usr/bin/env node
// Optional management connection when the pull listener is unavailable.
// Use the already installed snapshot control only if it matches GitHub master.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { CONTROL_REPOSITORY, CONTROL_DEFAULT_BRANCH } from './verify-github-release-boundaries.mjs';

export function operatorSnapshot({ target = 'gameserver', port = '5050', run = execFileSync } = {}) {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.@-]*$/.test(target) ||
      !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) {
    throw new Error('Invalid operator SSH destination');
  }
  const api = (path, field) => run('gh', [
    'api', '--hostname', 'github.com', `repos/${CONTROL_REPOSITORY}/${path}`, '--jq', field,
  ], { encoding: 'utf8', timeout: 30000 }).trim();
  const sha = api(`branches/${CONTROL_DEFAULT_BRANCH}`, '.commit.sha');
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Invalid release source');
  const encoded = api(`contents/server/release-db-snapshot.sh?ref=${sha}`, '.content');
  const source = Buffer.from(encoded, 'base64');
  if (!source.length) throw new Error('Snapshot control unavailable');
  const digest = createHash('sha256').update(source).digest('hex');
  const active = api('actions/workflows/release-api-cutover.yml/runs?per_page=50',
    '[.workflow_runs[] | select(.status != "completed")] | length');
  if (active !== '0') throw new Error('A production operation is already active');

  const script = `set -euo pipefail
umask 077
export DEPLOY_DIR=/srv/graduationproject_v2
cd "$DEPLOY_DIR"
exec 9>cutover-state/operator-release.lock
flock -n 9 || { echo 'Another operator task holds the release lock' >&2; exit 1; }
test ! -e pull-state/active && test ! -L pull-state/active || { echo 'Inspect unresolved pull receipt first' >&2; exit 1; }
test ! -e cutover-state/mutation-drained || { echo 'Production is in maintenance' >&2; exit 1; }
echo '${digest}  release-db-snapshot.sh' | sha256sum --check -
bash ./release-db-snapshot.sh ${sha} </dev/null
`;
  const output = run('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ConnectTimeout=12', '-o', 'ServerAliveInterval=30', '-p', port, target,
    'uid=$(id -u gh-deploy) && sudo -n -H -u gh-deploy env XDG_RUNTIME_DIR=/run/user/$uid bash -se',
  ], { input: script.replaceAll('\r\n', '\n'), encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] });
  if (!/^Online PostgreSQL snapshot verified: .* restore_rehearsal=true /m.test(output)) {
    throw new Error('Snapshot outcome unknown. Check the server receipt before retrying.');
  }
  return sha;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length > 4) throw new Error('Usage: node server/operator-snapshot.mjs [ssh-host] [port]');
    const sha = operatorSnapshot({ target: process.argv[2], port: process.argv[3] });
    console.log(`Online snapshot and isolated restore verified for control ${sha}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
