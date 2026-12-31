import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runStage } from './pull/apply.mjs';

const workflow = readFileSync(new URL('../.github/workflows/release-api-cutover.yml', import.meta.url), 'utf8');

test('integration seeds are mounted read-only outside the distributable runtime image', () => {
  const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const runner = read('apps/api/Dockerfile').split(' AS runner')[1];
  assert.match(runner, /COPY --from=builder \/app\/apps\/api\/prisma\/migrations /);
  assert.doesNotMatch(runner, /COPY .*\/apps\/api\s|COPY .*\/api\/prisma\s|COPY .*seed\.ts/);
  const initializer = read('docker-compose.integration.yml').split(/^  db-init:/m)[1].split(/^  \S/m)[0];
  assert.match(initializer, /\.\/apps\/api\/prisma\/seed\.ts:\/app\/apps\/api\/prisma\/seed\.ts:ro/);
  const ignored = read('.dockerignore').split(/\r?\n/);
  for (const pattern of ['**/.env', '**/.env.*', '**/.npmrc', '**/*.pem', '**/*.key', '**/pcu-app.json.asc',
    'apps/api/storage/', 'apps/api/backups/', 'server/', 'assets/']) assert.ok(ignored.includes(pattern), pattern);
});

test('only the publisher signs into GHCR and only the new package is pushed', () => {
  const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const build = read('.github/workflows/deploy-api.yml');
  assert.match(build, /docker\/login-action@/);
  assert.match(build, /pcu-graduationproject-v2-api-public:latest/);
  assert.doesNotMatch(build, /pcu-graduationproject-v2-api[:@']/);
  assert.match(build, /persist-credentials: false/);
  assert.ok(build.includes('DOCKER_CONFIG: ${{ runner.temp }}/pcu-anonymous'));
  assert.doesNotMatch(read('server/pull/host.mjs'), /github\.token|process\.env\.(?:GH_TOKEN|GITHUB_TOKEN)/);
  for (const file of ['server/release-orchestrate.sh', 'server/pull/host.mjs', 'server/pull/apply.mjs',
    'server/deploy/preflight.sh']) {
    assert.doesNotMatch(read(file), /ghcr\.user|GHCR_(TOKEN|USERNAME)|podman login|--password-stdin/);
  }
});

test('manual transfer seals only the verified image for the pinned production recipient', () => {
  const transfer = workflow.replaceAll('\r\n', '\n').split('\n  prepare_transfer:\n')[1].split(/\n  [a-z_]+:\n/)[0];
  assert.match(transfer, /inputs.operation == 'prepare-transfer'/);
  assert.match(transfer, /needs.authorize.result == 'success'/);
  assert.match(transfer, /environment: production/);
  assert.doesNotMatch(transfer, /packages:|skopeo login|GH_TOKEN|--src-authfile|github.token/);
  assert.match(transfer, /verify-release-source\.mjs/);
  assert.match(transfer, /needs.resolve_image.outputs.image \|\| needs.build_image.outputs.image/);
  assert.match(transfer, /skopeo copy --all --preserve-digests --src-no-creds/);
  assert.match(transfer, /--recipient-file server\/release-receiver\.asc/);
  assert.match(transfer, /path: \$\{\{ runner.temp \}\}\/api\.oci\.gpg\s+if-no-files-found: error/);
  assert.match(transfer, /retention-days: 1/);
  assert.doesNotMatch(transfer, /secrets\.|inputs\.final_api_image|appleboy|actions-gh-pages|release-orchestrate/);
  const key = readFileSync(new URL('./release-receiver.asc', import.meta.url), 'utf8');
  assert.match(key, /^-----BEGIN PGP PUBLIC KEY BLOCK-----/);
  assert.doesNotMatch(key, /PRIVATE KEY/);
});

test('hosted production jobs neither connect to the host nor expose operator credentials', () => {
  assert.doesNotMatch(workflow, /appleboy|tailscale|self-hosted|\b(?:ssh|scp|rsync)\b|DEPLOY_(?:HOST|PORT|USER|SSH_KEY|COMPOSE_PATH)|GHCR_(?:USERNAME|TOKEN)|secrets: inherit/i);
  assert.doesNotMatch(workflow, /(?:statuses|contents): write/);
  assert.match(workflow, /statuses: read/);
  const cutover = workflow.split('  cutover:')[1].split('  prepare_transfer:')[0];
  assert.match(cutover, /environment: production/);
  assert.match(cutover, /inputs.operation == 'check-pull'/);
  assert.doesNotMatch(cutover, /prepare-transfer/);
  assert.match(cutover, /name: \$\{\{ steps.request.outputs.name \}\}\s+path: \$\{\{ runner.temp \}\}\/production-request.json/);
  assert.doesNotMatch(cutover, /continue-on-error|retry|pull_request_target/);
  const service = readFileSync(new URL('pull/pcu-release.service', import.meta.url), 'utf8');
  assert.match(service, /flock -n -E 0 cutover-state\/operator-release.lock .*host.mjs poll/);
  assert.match(service, /^Restart=no$/m);
  assert.match(service, /^KillMode=control-group$/m);
  assert.doesNotMatch(service, /EnvironmentFile|token|\.env|sudo/);
});

test('local stages run once with bounded lifetimes, a fixed control directory and no inherited secrets', () => {
  const request = { source: 'c'.repeat(40), key: '123-1', image: 'test' };
  const settings = { request, directory: '/reviewed', deployDir: '/host', smokeUrl: 'https://public.example/asset' };
  for (const stage of ['preflight', 'backup', 'migrate', 'activate', 'health', 'smoke',
    'forward-fix', 'enable-build-review', 'assert-pre-migration', 'recover']) {
    const limit = ['assert-pre-migration', 'recover'].includes(stage) ? '10m' : stage === 'enable-build-review' ? '30m' : '60m';
    let calls = 0;
    assert.throws(() => runStage(stage, settings, (cmd, args, { env }) => {
      calls++;
      assert.equal(cmd, 'timeout');
      assert.deepEqual(args.map(arg => arg.replaceAll('\\', '/')), ['--kill-after=30s', limit, 'bash', '/reviewed/release-orchestrate.sh', stage]);
      assert.equal(env.RELEASE_CONTROL_DIR, '/reviewed');
      assert.equal(env.DEPLOY_DIR, '/host');
      assert.equal(env.PULL_API_IMAGE, 'false');
      assert.equal(env.WEB_RECOVERY_VERIFIED, stage === 'recover' ? 'true' : undefined);
      assert.equal(env.SMOKE_PUBLIC_OBJECT_URL, ['forward-fix', 'preflight'].includes(stage) ? settings.smokeUrl : undefined);
      for (const name of ['GH_TOKEN', 'GHCR_TOKEN', 'PAGES_DEPLOY_TOKEN', 'GITHUB_TOKEN', 'BASH_ENV']) assert.equal(env[name], undefined);
      throw new Error('fixture stage failed');
    }), /fixture stage failed/);
    assert.equal(calls, 1);
  }
  assert.throws(() => runStage('down', settings, () => assert.fail()), /Unknown host stage/);
});
