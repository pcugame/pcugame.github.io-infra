import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { apply, runStage } from './pull/apply.mjs';

const workflow = readFileSync(new URL('../.github/workflows/release-api-cutover.yml', import.meta.url), 'utf8');
test('snapshot rejects deployment and forward-fix inputs', () => {
 const base = { ...process.env, RELEASE_OPERATION: 'snapshot', FINAL_IMAGE: '', FORWARD_FIX_ACKNOWLEDGEMENT: '', EXPECTED_IMAGE_REPO: 'ghcr.io/pcugame/pcu-graduationproject-v2-api-public', GITHUB_OUTPUT: '/dev/null' };
 assert.equal(spawnSync('bash', ['server/release-inputs.sh'], { env: base }).status, 0);
 for (const key of ['FINAL_IMAGE', 'FORWARD_FIX_ACKNOWLEDGEMENT']) assert.notEqual(spawnSync('bash', ['server/release-inputs.sh'], { env: { ...base, [key]: 'unexpected' } }).status, 0, key);
});

test('snapshot shares the gate and invokes only the isolated restore control for that SHA', async () => {
  assert.match(workflow, /group: production-object-cutover/);
  assert.match(workflow, /inputs.operation == 'snapshot'/);
  const stages = [];
  const request = { source: '1'.repeat(40), key: '555-1', image: '' };
  const result = await apply('snapshot', {
    confirm: () => stages.push('confirm'),
    stage: stage => runStage(stage, { request, deployDir: '/host', directory: '/candidate' },
      (cmd, args, { env }) => {
        stages.push(cmd, ...args.map(arg => arg.replaceAll('\\', '/')));
        assert.equal(env.DEPLOY_DIR, '/host');
        assert.equal(env.BUILD_REVIEW_REHEARSAL_IMAGE, undefined);
      }),
  });
  assert.deepEqual(stages, ['confirm', 'timeout', '--kill-after=30s', '20m', 'bash', '/candidate/release-db-snapshot.sh', '1'.repeat(40)]);
  assert.equal(result, 'complete');
});
