// Run from the repository root with PLAYWRIGHT_MODULE and CHROME_PATH if needed.
// Uses a fresh mock browser context; production services are never contacted.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'vite';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const artifacts = process.env.MATERIAL_CAPTURE_DIR ?? '/tmp/material-tabs-captures';
await mkdir(artifacts, { recursive: true });
const vite = await createServer({ root: 'apps/web', mode: 'mock', server: { host: '127.0.0.1', port: 0, watch: null, hmr: false } });
await vite.listen();
const origin = `http://127.0.0.1:${vite.httpServer.address().port}`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true, args: ['--no-sandbox'] });
const errors = [];
const stage = (page, name) => page.getByRole('navigation', { name: '작품 작성 단계' }).getByRole('button', { name }).click();
const tab = (page, name) => page.getByRole('tab', { name: new RegExp(`^${name}`) });
const setup = async () => {
 const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
 // Keep developer-only controls from covering the product's actions during QA.
 await context.addInitScript(() => window.addEventListener('DOMContentLoaded', () => {
  const style = document.createElement('style'); style.textContent = '.mock-switcher { position: static !important; }'; document.head.append(style);
 }));
 const page = await context.newPage();
 page.on('pageerror', error => errors.push(error.message));
 page.on('dialog', dialog => {
  if (dialog.type() === 'beforeunload') return dialog.accept();
  errors.push('Unexpected native ' + dialog.type());
  return dialog.dismiss();
 });
 return { context, page };
};
async function capture(page, name) {
 await page.locator('.material-manager').scrollIntoViewIfNeeded();
 await page.screenshot({ path: `${artifacts}/${name}.png`, fullPage: true });
 const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll('.material-file, .material-panel')].some(row => row.clientWidth > 0 && row.scrollWidth > row.clientWidth + 1));
 assert.equal(overflow, false, `${name}: horizontal overflow`);
 assert.ok(await page.locator('[role=tab][aria-selected=true]').evaluate(tab => { const parent = tab.parentElement.getBoundingClientRect(), selected = tab.getBoundingClientRect(); return selected.left >= parent.left - 1 && selected.right <= parent.right + 1; }), `${name}: selected tab stays visible`);
}
async function checkSettingsDialogs() {
 const { context, page } = await setup();
 await page.goto(`${origin}/admin/years`);
 const settings = page.getByRole('button', { name: '설정', exact: true }).first();
 const panel = page.getByRole('dialog');
 const focused = locator => locator.evaluate(el => el === document.activeElement);
 const checkBackdrop = async () => {
  assert.ok(await page.locator('.dialog-overlay').evaluateAll(layers => layers.length && layers.every(layer => {
   const bounds = layer.getBoundingClientRect();
   return bounds.left === 0 && bounds.top === 0 && bounds.right === innerWidth && bounds.bottom === innerHeight;
  })), 'every active backdrop covers the viewport, including the desktop scrollbar gutter');
 };
 await settings.click();
 await panel.waitFor();
 await page.waitForFunction(() => document.activeElement.matches('[data-dialog-focus]'));
 const title = panel.getByLabel('제목', { exact: true });
 const original = await title.inputValue();
 const poster = panel.locator('.exhibition-poster-section input[type=file]').first();
 const uploadOwner = await poster.elementHandle();
 await title.fill('제출 전 임시 제목');
 await panel.getByRole('tab', { name: /삭제 관리/ }).click();
 const remove = panel.getByRole('button', { name: '전시회 삭제', exact: true });
 await remove.click();
 const confirm = page.getByRole('alertdialog');
 await confirm.waitFor();
 await checkBackdrop();
 const cancel = confirm.getByRole('button', { name: '취소' });
 assert.ok(await focused(cancel), 'destructive actions must focus Cancel first');
 await page.screenshot({ path: `${artifacts}/confirmation-mobile.png` });
 await page.keyboard.press('Shift+Tab');
 assert.ok(await focused(confirm.getByRole('button', { name: '전시회 삭제' })), 'focus stays inside the confirmation');
 await page.keyboard.press('Escape');
 await confirm.waitFor({ state: 'detached' });
 await checkBackdrop();
 await page.waitForFunction(() => document.activeElement.textContent.trim() === '전시회 삭제');
 assert.ok(await focused(remove), 'Escape returns to the action inside settings');
 await panel.getByRole('tab', { name: /기본 정보/ }).click();
 assert.equal(await title.inputValue(), '제출 전 임시 제목');
 await page.keyboard.press('Escape');
 await panel.waitFor({ state: 'detached' });
 await page.waitForFunction(() => document.activeElement.getAttribute('aria-label') === '설정' && !document.body.hasAttribute('data-scroll-locked'));
 assert.ok(await focused(settings), 'closing settings restores the opener');
 await settings.click();
 assert.equal(await title.inputValue(), original, 'closing settings discards the uncommitted edit');
 assert.ok(await poster.evaluate((input, prev) => input === prev, uploadOwner), 'the upload owner survives closing settings');
 await page.screenshot({ path: `${artifacts}/settings-mobile.png` });
 await page.mouse.click(2, 2);
 await panel.waitFor({ state: 'detached' });
 await settings.click();
 await title.fill('전시회 저장 검증');
 await panel.getByRole('button', { name: '설정 저장', exact: true }).click();
 await page.getByText('전시회 설정이 저장되었습니다.', { exact: true }).waitFor();
 await panel.waitFor({ state: 'detached' });
 await context.close();
}
async function checkGalleryDialogs() {
 const { context, page } = await setup();
 await page.goto(`${origin}/exhibitions/1`);
 const card = page.locator('.archive-card').filter({ has: page.locator('img') }).first();
 await card.press('Enter');
 const project = page.locator('.modal-panel--project[role=dialog]');
 const zoom = project.getByRole('button', { name: '확대해서 보기' });
 await zoom.click();
 const lightbox = page.getByRole('dialog', { name: '이미지 확대' });
 await lightbox.waitFor();
 await page.keyboard.press('Escape');
 await lightbox.waitFor({ state: 'detached' });
 await page.waitForFunction(() => document.activeElement.classList.contains('modal-visual__zoom'));
 assert.ok(await zoom.evaluate(button => button === document.activeElement), 'zoom returns to the project');
 await page.keyboard.press('Escape');
 await project.waitFor({ state: 'detached' });
 await page.waitForFunction(() => document.activeElement.classList.contains('archive-card') && !document.body.hasAttribute('data-scroll-locked'));
 assert.ok(await card.evaluate(button => button === document.activeElement), 'dismissal restores the selected card');
 await context.close();
}
try {
 await checkSettingsDialogs();
 await checkGalleryDialogs();
 const { context, page } = await setup();
 await page.goto(`${origin}/admin/projects/1/edit`);
 await stage(page, '파일 업로드'); await tab(page, '동영상').click();
 for (const width of [320, 390, 768, 1440]) for (const theme of ['light', 'dark']) {
  await page.setViewportSize({ width, height: 900 });
  await page.evaluate(theme => document.documentElement.setAttribute('data-theme', theme), theme);
  await capture(page, `normal-${width}-${theme}`);
 }
 await page.setViewportSize({ width: 320, height: 844 }); await tab(page, '웹 빌드').click();
 assert.ok(await page.locator('.material-panel:visible header').evaluate(header => header.clientHeight < 70), 'Web build heading stays compact');
 await capture(page, 'web-320');
 await page.setViewportSize({ width: 390, height: 844 });
 await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
 const more = page.getByRole('button', { name: /더보기$/ }).first();
 await more.focus(); await page.keyboard.press('Enter'); assert.equal(await page.getByRole('menu').count(), 1);
 await page.keyboard.press('ArrowDown'); await page.keyboard.press('Escape'); assert.equal(await more.evaluate(button => button === document.activeElement), true);
 await tab(page, '기타 자료').click();
 const file = { name: '아주_긴_파일이름_화면과_메뉴의_가로넘침을_확인하는_테스트_자료_2026.txt', mimeType: 'text/plain', buffer: Buffer.alloc(2 * 1024 * 1024, 65) };
 await page.locator('[data-file-group="materials"] input[type=file]').setInputFiles(file);
 await page.evaluate(async () => { const mock = await import('/src/lib/api/mock/transport.ts'); await mock.setMockControls({ worker: 'paused', delayMs: 200 }); });
 await page.getByRole('button', { name: '변경사항 적용', exact: true }).click();
 await page.locator('[data-phase="uploading"]').waitFor({ timeout: 30000 }); await capture(page, 'uploading-390');
 await tab(page, '웹 빌드').click();
 await page.locator('[data-phase="verifying"]').waitFor({ state: 'attached', timeout: 30000 });
 assert.equal(await tab(page, '웹 빌드').getAttribute('aria-selected'), 'true');
 assert.equal(await page.getByRole('dialog').count(), 0);
 await page.evaluate(async () => { const mock = await import('/src/lib/api/mock/transport.ts'); await mock.setMockControls({ worker: 'fail', delayMs: 0 }); });
 await page.getByRole('button', { name: '실패 파일 보기' }).waitFor({ timeout: 30000 });
 assert.equal(await tab(page, '웹 빌드').getAttribute('aria-selected'), 'true');
 await page.getByRole('button', { name: '실패 파일 보기' }).click();
 await page.locator('.material-file__details').filter({ hasText: '테스트_자료' }).locator('summary').click();
 for (const width of [320, 390, 768, 1440]) for (const theme of ['light', 'dark']) {
  await page.setViewportSize({ width, height: 900 });
  await page.evaluate(theme => document.documentElement.setAttribute('data-theme', theme), theme);
  await capture(page, `failed-${width}-${theme}`);
 }
 await page.evaluate(async () => { const mock = await import('/src/lib/api/mock/transport.ts'); await mock.setMockControls({ worker: 'auto', delayMs: 0 }); });
 const stableId = await page.locator('[data-file-id]').getAttribute('data-file-id');
 await page.reload(); await stage(page, '파일 업로드'); await tab(page, '기타 자료').click();
 assert.equal(await page.locator('[data-file-id]').getAttribute('data-file-id'), stableId);
 await page.getByRole('button', { name: '변경사항 적용', exact: true }).click();
 await page.locator('[data-phase="failed"]').waitFor({ timeout: 30000 });
 await page.locator('[data-file-id] input[type=file]').setInputFiles(file);
 await page.locator('[data-phase="ready"]').waitFor({ timeout: 30000 });
 await page.getByRole('button', { name: '변경사항 적용', exact: true }).click();
 await page.getByText('적용되었습니다.', { exact: true }).waitFor({ timeout: 30000 });
 assert.equal(await page.locator('.material-file__name').filter({ hasText: '테스트_자료' }).count(), 1);
 assert.equal(await page.locator('[data-file-id]').count(), 0);
 await context.close();
 for (const role of ['ADMIN', 'owner']) {
  const { context, page } = await setup();
  await page.goto(origin);
  await page.getByRole('combobox', { name: 'Mock 사용자' }).selectOption(role);
  await page.waitForFunction(async role => { const mock = await import('/src/lib/api/mock/transport.ts'); return (await mock.reloadMockState()).authUser === role; }, role);
  await page.goto(`${origin}/${role === 'ADMIN' ? 'admin' : 'me'}/projects/new`);
  await page.getByLabel('작품명 *', { exact: true }).fill(`자료 관리 검증 ${role}`);
  const exhibition = page.getByLabel('전시회 *', { exact: true });
  await exhibition.locator('option:not([value=""]):not(:disabled)').first().waitFor({ state: 'attached' });
  await exhibition.selectOption(await exhibition.locator('option:not([value=""]):not(:disabled)').first().getAttribute('value'));
  await page.getByLabel('공개 범위', { exact: true }).selectOption('STAFF');
  await stage(page, '게임 정보');
  await page.getByLabel('이름', { exact: true }).fill('테스트학생'); await page.getByLabel('학번', { exact: true }).fill('20260001');
  await stage(page, '파일 업로드'); assert.equal(await tab(page, '포스터').getAttribute('aria-selected'), 'true');
  await capture(page, `new-empty-${role}`);
  if (role === 'owner') {
   await page.locator('.material-manager').screenshot({ path: `${artifacts}/uppy-picker.png` });
  }
  await tab(page, '기타 자료').click();
  const target = page.locator('[data-file-group="materials"]');
  if (role === 'ADMIN') {
   const chooser = page.waitForEvent('filechooser');
   await target.getByRole('button', { name: '기타 자료 파일 선택' }).click();
   await (await chooser).setFiles({ name: 'registration.txt', mimeType: 'text/plain', buffer: Buffer.from('registration') });
  } else {
   const dataTransfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['registration'], 'registration.txt', { type: 'text/plain' }));
    return data;
   });
   await target.dispatchEvent('dragenter', { dataTransfer });
   await target.locator('.material-panel__drop').waitFor();
   await target.dispatchEvent('drop', { dataTransfer });
   await target.locator('.material-panel__drop').waitFor({ state: 'detached' });
   await dataTransfer.dispose();
  }
  await target.getByText('registration.txt', { exact: true }).first().waitFor();
  assert.equal(await page.evaluate(async () => { const mock = await import('/src/lib/api/mock/transport.ts'); return Object.keys((await mock.reloadMockState()).sessions).length; }), 0);
  await stage(page, '미리보기'); await page.getByRole('button', { name: '저장', exact: true }).click();
  await page.waitForURL(/\/admin\/projects\/\d+\/edit/, { timeout: 30000 });
  await page.getByRole('heading', { name: '작품 수정', exact: true }).waitFor();
  await stage(page, '파일 업로드'); await tab(page, '기타 자료').click();
  assert.equal(await page.locator('.material-file__name').filter({ hasText: 'registration.txt' }).count(), 1);
  assert.equal(await page.getByRole('dialog').count(), 0);
  await page.getByRole('button', { name: 'registration.txt 더보기' }).click(); await page.getByRole('menuitem', { name: '삭제', exact: true }).click();
  assert.ok(await page.getByText('삭제 예정', { exact: true }).count());
  await page.getByRole('button', { name: 'registration.txt 더보기' }).click(); await page.getByRole('menuitem', { name: '삭제 취소' }).click();
  await context.close();
 }
 assert.deepEqual(errors, []);
 console.log(JSON.stringify({ result: 'passed', artifacts, widths: [320, 390, 768, 1440], themes: ['light', 'dark'], roles: ['ADMIN', 'USER'] }));
} finally { await browser.close(); await vite.close(); }
