// GitHub App authentication for the host. The app key and each installation
// token stay in this process, separate from the Ed25519 deployment receipts.
import { createPrivateKey, sign } from 'node:crypto';
import { CONTROL_REPOSITORY as repo } from '../verify-github-release-boundaries.mjs';
import { github, githubApi } from './protocol.mjs';

const [owner, repository] = repo.split('/');
export const permissions = Object.freeze({ actions: 'read', contents: 'read', statuses: 'write' });

function appJwt(id, key, time) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const seconds = Math.floor(time / 1000);
  const body = encode({ alg: 'RS256', typ: 'JWT' }) + '.' +
    encode({ iss: String(id), iat: seconds - 60, exp: seconds + 540 });
  return body + '.' + sign('RSA-SHA256', Buffer.from(body), key).toString('base64url');
}

function checkGrant(grant) {
  if (!grant || Object.entries(permissions).some(([name, access]) => grant[name] !== access)
      || Object.keys(grant).some(name => !Object.hasOwn(permissions, name) && !(name === 'metadata' && grant.metadata === 'read'))) {
    throw new Error('Unexpected GitHub App permissions');
  }
}

export function appCredential({ id, pem, owner: account, permissions: grant }) {
  if (account?.login !== owner || !Number.isSafeInteger(id) || id <= 0
      || typeof pem !== 'string' || createPrivateKey(pem).asymmetricKeyType !== 'rsa') {
    throw new Error('Unexpected GitHub App account or key');
  }
  checkGrant(grant);
  return { id, pem };
}

export function productionApi(config, { fetchImpl = fetch, now = Date.now, pause } = {}) {
  let key;
  try {
    if (!Number.isSafeInteger(config.id) || config.id <= 0 || typeof config.pem !== 'string') throw new Error();
    key = createPrivateKey(config.pem);
    if (key.asymmetricKeyType !== 'rsa') throw new Error();
  } catch { throw new Error('Invalid production GitHub App credential'); }

  let api, expires = 0;
  async function grant() {
    const jwt = appJwt(config.id, key, now());
    const request = githubApi(jwt, fetchImpl, pause);
    // The recipient key is public. A decryptable envelope alone doesn't
    // establish who owns the app, even when its target repository matches.
    const app = await request('/app');
    if (app.id !== config.id || app.owner?.login !== owner) {
      throw new Error('Unexpected GitHub App identity');
    }
    checkGrant(app.permissions);
    const installation = await request('/repos/' + repo + '/installation');
    if (installation.account?.login !== owner || installation.app_id !== config.id
        || !Number.isSafeInteger(installation.id) || installation.id <= 0 || installation.suspended_at
        || installation.repository_selection !== 'selected') {
      throw new Error('Install the private GitHub App on the selected control repository only');
    }
    checkGrant(installation.permissions);
    const value = await request('/app/installations/' + installation.id + '/access_tokens', {
      repositories: [repository], permissions,
    });
    checkGrant(value.permissions);
    const deadline = Date.parse(value.expires_at);
    if (!Number.isFinite(deadline) || deadline <= now() + 120000 || !/^\S+$/.test(value.token ?? '')
        || value.repositories?.length !== 1 || value.repositories[0].full_name !== repo) {
      throw new Error('Expected a fresh token scoped to the control repository');
    }
    api = github(value.token, fetchImpl, pause);
    expires = deadline;
  }

  return async (path, status) => {
    // A release can span several one-hour tokens. Refresh before an API
    // handoff, never by re-executing a deployment stage.
    if (now() + 120000 >= expires) await grant();
    return api(path, status);
  };
}
