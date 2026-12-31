import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const limits = {
  preflight: 60, backup: 60, migrate: 60, activate: 60, health: 60, smoke: 60,
  snapshot: 20, 'enable-build-review': 30, 'forward-fix': 60,
  'assert-pre-migration': 10, recover: 10,
};

// Pull before maintenance. Neither the status token nor the temporary registry
// auth file belongs in checkout, .env, backup, migration or runtime containers.
export function pullImage(image, username, token, exec = execFileSync) {
  const directory = mkdtempSync(join(process.env.XDG_RUNTIME_DIR, 'pcu-auth-'));
  const auth = join(directory, 'auth.json');
  try {
    exec('podman', ['login', '--authfile', auth, '--username', username, '--password-stdin', 'ghcr.io'],
      { input: token, timeout: 60000 });
    exec('timeout', ['--kill-after=30s', '60m', 'podman', 'pull', '--authfile', auth, '--quiet', image],
      { stdio: ['ignore', 'inherit', 'inherit'] });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function runStage(stage, { request, directory, deployDir, smokeUrl }, exec = execFileSync) {
  if (!Object.hasOwn(limits, stage)) throw new Error('Unknown host stage');
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
    DEPLOY_DIR: deployDir, RELEASE_CONTROL_DIR: directory, RELEASE_SOURCE_SHA: request.source,
    RELEASE_RUN_KEY: request.key, FINAL_IMAGE: request.image, PULL_API_IMAGE: 'false',
  };
  if (stage === 'recover') env.WEB_RECOVERY_VERIFIED = 'true';
  if (smokeUrl && ['preflight', 'forward-fix'].includes(stage)) env.SMOKE_PUBLIC_OBJECT_URL = smokeUrl;
  const args = stage === 'snapshot'
    ? [join(directory, 'release-db-snapshot.sh'), request.source]
    : [join(directory, 'release-orchestrate.sh'), stage];
  // GNU timeout owns the process group, including any nested Bash children.
  exec('timeout', ['--kill-after=30s', limits[stage] + 'm', 'bash', ...args],
    { cwd: deployDir, env, stdio: ['ignore', 'inherit', 'inherit'] });
}

// Status reports never substitute for local gates. In particular a migration
// failure may mean SQL actually committed; only the fsynced marker decides.
export async function apply(operation, { stage, confirm, report, waitPages }) {
  if (operation === 'check-pull') return 'complete';
  if (['snapshot', 'enable-build-review', 'forward-fix'].includes(operation)) {
    await confirm();
    stage(operation);
    return 'complete';
  }
  if (operation !== 'release') throw new Error('Unsupported production operation');
  stage('preflight');
  await confirm();
  try {
    stage('backup');
    stage('migrate');
  } catch {
    stage('assert-pre-migration');
    await report('recoverable');
    await waitPages('recovery');
    stage('recover');
    return 'recovered';
  }
  stage('activate');
  stage('health');
  await report('healthy');
  await waitPages('smoke');
  stage('smoke');
  return 'complete';
}
