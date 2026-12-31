import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/release-api-cutover.yml', import.meta.url), 'utf8');
const steps = workflow.split(/^      - /m).slice(1);

test('manual transfer seals only the verified image for the pinned production recipient', () => {
  const transfer = workflow.replaceAll('\r\n', '\n').split('\n  prepare_transfer:\n')[1].split(/\n  [a-z_]+:\n/)[0];
  assert.match(transfer, /inputs.operation == 'prepare-transfer'/);
  assert.match(transfer, /needs.authorize.result == 'success'/);
  assert.match(transfer, /environment: production/);
  assert.match(transfer, /packages: read/);
  assert.match(transfer, /verify-release-source\.mjs/);
  assert.match(transfer, /needs.resolve_image.outputs.image \|\| needs.build_image.outputs.image/);
  assert.match(transfer, /skopeo copy --all --preserve-digests/);
  assert.match(transfer, /--recipient-file server\/release-receiver\.asc/);
  assert.match(transfer, /path: \$\{\{ runner.temp \}\}\/api\.oci\.gpg\s+if-no-files-found: error/);
  assert.match(transfer, /retention-days: 1/);
  assert.doesNotMatch(transfer, /secrets\.|inputs\.final_api_image|appleboy|actions-gh-pages|release-orchestrate/);
  const key = readFileSync(new URL('./release-receiver.asc', import.meta.url), 'utf8');
  assert.match(key, /^-----BEGIN PGP PUBLIC KEY BLOCK-----/);
  assert.doesNotMatch(key, /PRIVATE KEY/);
});

test('every release SSH/SCP action allows bounded connection establishment, including recovery', () => {
  const remote = steps.filter(step => /uses: appleboy\/(?:ssh|scp)-action@/.test(step));
  assert.equal(remote.length, 13);
  for (const step of remote) {
    assert.match(step, /^          timeout: 120s$/m, step.split('\n')[0]);
    assert.doesNotMatch(step, /retry|continue-on-error:/i);
  }
});

test('connection timeout does not replace release command limits or retry stateful stages', () => {
  const find = name => {
    const matches = steps.filter(step => step.startsWith(`name: ${name}\n`));
    assert.equal(matches.length, 1, name);
    return matches[0];
  };
  for (const name of ['Preflight verified release', 'Back up and drain production', 'Apply release migrations',
    'Activate API and workers', 'Verify complete runtime health', 'Run final release smoke and record evidence',
    'Run forward fix']) {
    assert.match(find(name), /^          command_timeout: 60m$/m);
  }
  assert.match(find('Enable build review on the verified running release'), /^          command_timeout: 30m$/m);
  assert.match(find('Snapshot DB and verify isolated restore'), /^          command_timeout: 20m$/m);
  for (const name of ['Check persisted pre-migration recovery boundary', 'Recover original runtime only before migration attempt']) {
    assert.match(find(name), /^          command_timeout: 10m$/m);
  }
  assert.match(find('Apply release migrations'), /script: bash "\$\{DEPLOY_DIR\}\/release-orchestrate.sh" migrate/);
});
