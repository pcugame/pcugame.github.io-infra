import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { appCredential, productionApi } from './pull/github-app.mjs';
import { registration } from './pull/register-app.mjs';
import { importApp } from './pull/import-app.mjs';

const id = 9876;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
const repo = 'pcugame/pcugame.github.io-infra';
const api = 'https://api.github.com';
const identity = api + '/app';
const install = api + '/repos/' + repo + '/installation';
const issue = api + '/app/installations/42/access_tokens';
const permissions = { contents: 'read', actions: 'read', statuses: 'write' };
const owner = { login: 'pcugame' };
const app = { id, pem, owner, permissions, slug: 'pcu-example', client_secret: 'must-not-be-stored' };
const installation = { id: 42, app_id: id, account: owner, permissions: { metadata: 'read', ...permissions },
  repository_selection: 'selected', suspended_at: null };
const start = Date.parse('2026-12-31T04:00:00Z');
function issued(at, token) {
  return { permissions, expires_at: new Date(at + 3600000).toISOString(), token, repositories: [{ full_name: repo }] };
}
const ok = data => ({ ok: true, json: async () => data });

test('app JWT and grant are confined to GitHub and one repository and refresh during a long release', async () => {
  let time = start, generation = 0;
  const calls = [];
  const status = { state: 'success', description: 'signed receipt' };
  const fake = async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'error');
    const auth = options.headers.Authorization;
    if (url === identity || url === install || url === issue) {
      const [header, claims, sig] = auth.slice('Bearer '.length).split('.');
      const decode = part => JSON.parse(Buffer.from(part, 'base64url'));
      assert.deepEqual(decode(header), { alg: 'RS256', typ: 'JWT' });
      assert.deepEqual(decode(claims), { iss: String(id), iat: time / 1000 - 60, exp: time / 1000 + 540 });
      assert.ok(verify('RSA-SHA256', Buffer.from(header + '.' + claims), publicKey, Buffer.from(sig, 'base64url')));
      if (url === identity) return ok({ id, owner, permissions });
      if (url === install) return ok(installation);
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), { repositories: ['pcugame.github.io-infra'], permissions });
      return ok(issued(time, 'ephemeral-' + ++generation));
    }
    assert.equal(auth, 'Bearer ephemeral-' + generation);
    if (options.method === 'POST') assert.deepEqual(JSON.parse(options.body), status);
    return ok({ result: 'ok' });
  };
  const query = productionApi({ id, pem }, { fetchImpl: fake, now: () => time, pause: async () => {} });
  const path = '/statuses/' + 'a'.repeat(40);
  await query('/actions/runs');
  await query(path, status);
  time += 59 * 60000;
  await query(path, status);
  const base = api + '/repos/' + repo;
  assert.deepEqual(calls, [identity, install, issue, base + '/actions/runs', base + path, identity, install, issue, base + path]);
  assert.equal(generation, 2);
});

test('wrong owner, overbroad grants, missing permissions or expiry never reach the workflow', async () => {
  for (const invalid of [{ owner: { login: 'other' } }, { permissions: { ...permissions, contents: 'write' } },
    { permissions: { ...permissions, packages: 'read' } }, { id: 0 }]) {
    assert.throws(() => appCredential({ ...app, ...invalid }));
  }
  for (const [changed, token, registered] of [
    [{}, {}, { id: id + 1 }], [{}, {}, { owner: { login: 'other' } }],
    [{}, {}, { permissions: { ...permissions, packages: 'read' } }],
    [{ app_id: 4 }], [{ repository_selection: 'all' }], [{ account: { login: 'other' } }],
    [{ suspended_at: '2026' }], [{ permissions: { statuses: 'write' } }],
    [{}, { expires_at: new Date(start).toISOString() }], [{}, { token: '' }],
    [{}, { repositories: [{ full_name: repo }, { full_name: 'other/other' }] }],
    [{}, { repositories: [{ full_name: 'pcugame/pcugame.github.io' }] }],
    [{}, { permissions: { ...permissions, actions: 'write' } }],
  ]) {
    const paths = [];
    const query = productionApi({ id, pem }, { now: () => start, pause: async () => {},
      fetchImpl: async url => {
        paths.push(url);
        if (url === identity) return ok({ id, owner, permissions, ...registered });
        if (url === install) return ok({ ...installation, ...changed });
        return ok({ ...issued(start, 'this-is-private'), ...token });
      } });
    await assert.rejects(query('/actions/runs'), /GitHub App|fresh token/);
    if (registered) assert.deepEqual(paths, [identity]);
    assert.ok(paths.every(path => path === identity || path === install || path === issue));
  }
  assert.throws(() => productionApi({ id, pem: 'secret' }), /Invalid production GitHub App/);
});

test('one-time registration requires the local session, ignores foreign apps and never returns the key', async t => {
  const home = mkdtempSync(join(tmpdir(), 'pcu-registration-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const target = join(home, 'pcu-app.json.asc');
  let requests = 0;
  const origin = 'http://127.0.0.1:47831';
  const server = registration({ origin, config: home, encrypt(value) {
    assert.deepEqual(JSON.parse(value), { id, pem });
    return 'sealed fixture';
  }, fetchImpl: async (url, options) => {
    assert.equal(url, api + '/app-manifests/test-code123/conversions');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    return ok(++requests === 1 ? { ...app, owner: { login: 'other' } } : app);
  } });
  t.after(() => server.close());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const get = (path, cookie = '', host = '127.0.0.1:47831') => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method: 'GET', path, headers: { host, cookie, connection: 'close' } }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.once('error', reject);
    req.end();
  });
  assert.equal((await get('/register', '', 'foreign.example')).status, 403);
  const page = await get('/register');
  const state = page.body.match(/new\?state=([a-f0-9]{64})/)[1];
  const cookie = page.headers['set-cookie'][0].split(';')[0];
  const manifest = JSON.parse(page.body.match(/name="manifest" value='([^']+)'/)[1]);
  assert.equal(manifest.public, false);
  assert.deepEqual(manifest.hook_attributes, { active: false, url: 'https://pcugame.github.io/' });
  assert.equal(manifest.redirect_url, origin + '/return');
  assert.deepEqual(manifest.default_permissions, permissions);
  const path = '/return?code=test-code123&state=' + state;
  assert.equal((await get(path)).status, 403);
  assert.equal((await get(path + 'invalid', cookie)).status, 403);
  assert.equal(requests, 0);
  assert.equal((await get(path, cookie)).status, 400);
  assert.equal(existsSync(target), false);
  const result = await get(path, cookie);
  assert.equal(result.status, 303);
  assert.equal(result.headers.location, 'https://github.com/apps/pcu-example/installations/new');
  assert.equal(result.body, '');
  assert.equal(readFileSync(target, 'utf8'), 'sealed fixture');
  if (process.platform !== 'win32') assert.equal(statSync(target).mode & 0o777, 0o600);
  assert.throws(() => registration({ origin, config: home }), /already exists/);
  assert.equal(requests, 2);
});

test('import never writes a secret until the installation, repository and workflow are verified', async t => {
  const home = mkdtempSync(join(tmpdir(), 'pcu-import-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const target = join(home, 'app.json');
  const sealed = '-----BEGIN PGP MESSAGE-----\nfixture';
  const open = () => JSON.stringify({ id, pem, other: 'discard' });
  const repoInfo = { full_name: repo, default_branch: 'master', archived: false };
  const workflow = { path: '.github/workflows/release-api-cutover.yml', state: 'active' };
  await assert.rejects(importApp(pem, home, open), /armored/);
  await assert.rejects(importApp(sealed, home, () => 'unsafe text'), /decrypt/);
  await assert.rejects(importApp(sealed, home, open, () => async () => ({ ...repoInfo, archived: true })), /repository/);
  await assert.rejects(importApp(sealed, home, open, () => async path => {
    if (path) throw new Error('access denied');
    return repoInfo;
  }), /access denied/);
  for (const invalid of [{ state: 'disabled_manually' }, { path: '.github/workflows/other.yml' }]) {
    await assert.rejects(importApp(sealed, home, open, () => async path =>
      path ? { ...workflow, ...invalid } : repoInfo), /active production workflow/);
  }
  assert.equal(existsSync(target), false);
  const paths = [];
  const active = await importApp(sealed, home, open, credential => {
    assert.deepEqual(credential, { id, pem });
    return async path => { paths.push(path); return path ? workflow : repoInfo; };
  });
  assert.equal(active, id);
  assert.deepEqual(paths, ['', '/actions/workflows/release-api-cutover.yml']);
  assert.deepEqual(JSON.parse(readFileSync(target)), { id, pem });
  if (process.platform !== 'win32') assert.equal(statSync(target).mode & 0o777, 0o600);
  await assert.rejects(importApp(sealed, home, open), /preserved/);
});
