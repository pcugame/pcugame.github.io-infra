import assert from 'node:assert/strict';
import test from 'node:test';
import { operatorSnapshot } from './operator-snapshot.mjs';

const sha = 'a'.repeat(40);
function fixture({ pending = '0', source = sha, receipt = 'Online PostgreSQL snapshot verified: path=fixture restore_rehearsal=true api_image_id=fixture' } = {}) {
  const connections = [];
  const run = (command, args, options) => {
    if (command === 'gh') {
      const route = args[3];
      assert.deepEqual(args.slice(0, 3), ['api', '--hostname', 'github.com']);
      if (route === 'repos/pcugame/pcugame.github.io-infra/branches/master') return source;
      if (route.endsWith('contents/server/release-db-snapshot.sh?ref=' + sha)) return 'YWJj';
      if (route.includes('actions/workflows/release-api-cutover.yml/runs?')) return pending;
      assert.fail('unexpected GitHub request');
    }
    assert.equal(command, 'ssh');
    connections.push({ args, input: options.input });
    return receipt;
  };
  return { connections, invoke: (config = {}) => operatorSnapshot({ run, ...config }) };
}

test('uses the installed control matching the exact GitHub blob over one authenticated connection', () => {
  const f = fixture();
  assert.equal(f.invoke(), sha);
  assert.equal(f.connections.length, 1);
  const { args, input } = f.connections[0];
  for (const arg of ['StrictHostKeyChecking=yes', 'BatchMode=yes', 'gameserver', '5050']) assert.ok(args.includes(arg));
  assert.match(input, /flock -n 9/);
  assert.match(input, /test ! -e pull-state\/active && test ! -L pull-state\/active/);
  assert.match(input, /test ! -e cutover-state\/mutation-drained/);
  assert.match(input, /ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  release-db-snapshot\.sh/);
  assert.ok(input.indexOf('sha256sum --check -') < input.indexOf('bash ./release-db-snapshot.sh'));
  assert.ok(input.includes('bash ./release-db-snapshot.sh ' + sha + ' </dev/null'));
  assert.doesNotMatch(input, /deploy\.sh|release-orchestrate|apply-contract|systemctl|pg_restore/);
});

test('refuses another release, invalid source, or SSH option injection before connecting', () => {
  for (const [responses, options] of [[{ pending: '1' }], [{ pending: '' }], [{ source: 'master' }],
    [{}, { target: '-Ffile' }], [{}, { port: '65536' }], [{}, { target: 'host other' }]]) {
    const f = fixture(responses);
    assert.throws(() => f.invoke(options));
    assert.equal(f.connections.length, 0);
  }
});

test('a missing restore result does not trigger a second snapshot', () => {
  const f = fixture({ receipt: 'release-db-snapshot.sh: OK' });
  assert.throws(() => f.invoke(), /outcome unknown/);
  assert.equal(f.connections.length, 1);
});
