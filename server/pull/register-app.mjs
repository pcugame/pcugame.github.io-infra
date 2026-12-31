// Run on the owner's PC. Only a GPG envelope for the production host leaves
// this process. Never log GitHub's callback, code, or private response.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONTROL_REPOSITORY as repo } from '../verify-github-release-boundaries.mjs';
import { appCredential, permissions } from './github-app.mjs';

export const recipient = '82D0ACF05FE751168C49045F850631C26A57FF9E';

export function seal(value) {
  const cwd = mkdtempSync(join(tmpdir(), 'pcu-app-'));
  try {
    writeFileSync(join(cwd, 'receiver.asc'), readFileSync(new URL('../release-receiver.asc', import.meta.url)));
    const run = (args, input) => execFileSync('gpg', ['--batch', '--no-options', '--no-tty', '--homedir', '.', ...args],
      { cwd, input, timeout: 15000, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const key = run(['--with-colons', '--show-keys', 'receiver.asc']);
    if (key.match(/^pub:/gm)?.length !== 1 || key.split(/\r?\n/).find(line => line.startsWith('fpr:'))?.split(':')[9] !== recipient) {
      throw new Error('Wrong production recipient');
    }
    const encrypted = run(['--armor', '--recipient-file', 'receiver.asc', '--output', '-', '--encrypt'], value);
    if (!encrypted.startsWith('-----BEGIN PGP MESSAGE-----')) throw new Error('Missing encrypted envelope');
    return encrypted;
  } finally { rmSync(cwd, { force: true, recursive: true }); }
}

export function registration({ origin, config, fetchImpl = fetch, encrypt = seal }) {
  const state = randomBytes(32).toString('hex');
  const manifest = {
    name: 'PCU release ' + randomBytes(4).toString('hex'),
    url: 'https://github.com/' + repo,
    description: 'Read approved deployment jobs and post signed commit statuses for the PCU production host.',
    public: false, default_events: [], default_permissions: permissions,
    // The manifest schema requires a URL even though delivery is disabled.
    hook_attributes: { active: false, url: 'https://pcugame.github.io/' },
    redirect_url: origin + '/return',
  };
  const target = join(config, 'pcu-app.json.asc');
  if (existsSync(target)) throw new Error('An encrypted app file already exists. No change made.');
  let claimed = false;
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action https://github.com");
    const fail = (status, text) => { res.writeHead(status); res.end(text); };
    if (req.method !== 'GET' || 'http://' + req.headers.host !== origin || !req.url.startsWith('/')) return fail(403, 'Denied');
    if (req.url === '/register') {
      res.setHeader('Set-Cookie', 'pcu_setup=' + state + '; Path=/return; HttpOnly; SameSite=Lax; Max-Age=3600');
      res.end(`<!doctype html><html lang="ko"><meta charset="utf-8"><title>PCU 배포 앱 등록</title>
        <main><h1>PCU 배포 앱 등록</h1>
        <p>GitHub에서 <strong>pcugame</strong> 계정으로 로그인했는지 확인해 주세요.</p>
        <p>비공개 앱으로 등록한 뒤 Only select repositories에서 <b>pcugame.github.io-infra</b> 하나만 선택하세요.</p>
        <p>Actions와 코드 읽기, 커밋 상태 쓰기를 요청합니다. 새 키는 운영 서버의 공개키로 암호화해 pcu-app.json.asc에 저장합니다.</p>
        <form method="post" action="https://github.com/settings/apps/new?state=${state}">
          <input type="hidden" name="manifest" value='${JSON.stringify(manifest)}'>
          <button type="submit">GitHub에서 앱 등록 시작</button>
        </form></main></html>`);
      return;
    }
    const url = new URL(origin + req.url);
    const code = url.searchParams.get('code');
    if (url.pathname !== '/return' || claimed || url.searchParams.get('state') !== state
        || !req.headers.cookie?.split(/; */).includes('pcu_setup=' + state)
        || !/^[a-zA-Z0-9_-]{8,256}$/.test(code ?? '')) return fail(403, 'Invalid registration session');
    claimed = true;
    try {
      const response = await fetchImpl('https://api.github.com/app-manifests/' + code + '/conversions', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'pcu-production-registration',
          'X-GitHub-Api-Version': '2022-11-28' },
      });
      if (!response.ok) throw new Error();
      const app = await response.json();
      if (!/^[a-z0-9-]+$/.test(app.slug ?? '') || app.owner?.login !== 'pcugame') {
        fail(400, 'pcugame 계정으로 만든 앱만 등록할 수 있습니다. 서버에 저장하지 않았습니다.');
        return;
      }
      const credential = appCredential(app);
      const envelope = encrypt(JSON.stringify(credential) + '\n');
      writeFileSync(target, envelope, { flag: 'wx', mode: 0o600, flush: true });
      console.log('앱 등록 완료 (' + app.id + ') https://github.com/apps/' + app.slug + '/installations/new');
      console.log('대상 저장소에 설치한 뒤 운영자에게 암호화된 pcu-app.json.asc만 전달하세요.');
      res.writeHead(303, { Location: 'https://github.com/apps/' + app.slug + '/installations/new' });
      res.end();
      server.close();
    } catch {
      fail(400, '앱 등록 정보를 확인하거나 저장하지 못했습니다. 관리자에게 알려 주세요. 코드는 공유하지 마세요.');
    } finally { claimed = false; }
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  const config = process.cwd();
  // Check the local tools and recipient before the owner registers anything.
  try { seal('PCU registration check'); }
  catch { console.error('GnuPG 또는 운영 서버 공개키를 확인하세요. 앱을 등록하지 않았습니다.'); process.exit(1); }
  const port = 47831;
  const origin = 'http://127.0.0.1:' + port;
  const server = registration({ config, origin });
  server.listen(port, '127.0.0.1', () => console.log('pcugame 계정으로 브라우저에서 ' + origin + '/register 를 여세요.'));
  setTimeout(() => server.close(), 60 * 60000).unref();
}
