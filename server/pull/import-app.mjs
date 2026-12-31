// Receive only the encrypted enrollment file. Validate the live installation
// before creating any credential or changing the running listener.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONTROL_REPOSITORY as repo } from '../verify-github-release-boundaries.mjs';
import { productionApi } from './github-app.mjs';
import { workflow } from './protocol.mjs';

function decrypt(envelope) {
  return execFileSync('gpg', ['--batch', '--no-options', '--pinentry-mode', 'error',
    '--homedir', '/srv/graduationproject_v2/cutover-state/transfer-gnupg', '--decrypt'], {
    input: envelope, timeout: 15000, maxBuffer: 64 * 1024, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  });
}

export async function importApp(envelope, config, open = decrypt, api = productionApi) {
  const target = join(config, 'app.json');
  if (existsSync(target)) throw new Error('Existing app.json preserved. Review the active installation before rotation.');
  if (envelope.length > 65536 || !/^-----BEGIN PGP MESSAGE-----\r?\n/.test(envelope)) {
    throw new Error('Expected the armored production registration file');
  }
  let credential;
  try {
    const { id, pem } = JSON.parse(open(envelope));
    credential = { id, pem };
  } catch { throw new Error('Could not decrypt the production registration file'); }
  const query = api(credential);
  const actual = await query('');
  if (actual?.full_name !== repo || actual.default_branch !== 'master' || actual.archived !== false) {
    throw new Error('Unexpected production repository');
  }
  const targetWorkflow = await query('/actions/workflows/' + workflow);
  if (targetWorkflow?.path !== '.github/workflows/' + workflow || targetWorkflow.state !== 'active') {
    throw new Error('Expected the active production workflow');
  }
  mkdirSync(config, { recursive: true, mode: 0o700 });
  writeFileSync(target, JSON.stringify(credential) + '\n', { flag: 'wx', mode: 0o600, flush: true });
  return credential.id;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  try {
    const id = await importApp(readFileSync(0, 'utf8'), join(process.env.HOME, '.config/pcu-release'));
    console.log('Verified GitHub App ' + id + '. No listener or production service changed.');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
