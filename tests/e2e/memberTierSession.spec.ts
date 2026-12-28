// The member gate with an expired login cookie, the settings window and the
// transcription page. The fake server only knows the visitor after /auth/me.
import { expect, test, type Page } from '@playwright/test';

const PLUS = { gate: true, signedIn: true, access: 'shared', tier: 'plus' };
const FREE = { gate: true, signedIn: true, access: 'own_key', tier: 'free' };
const SIGNED_OUT = { gate: true, signedIn: false, access: 'unknown', tier: null };

type Server = { cookieFresh: boolean; membership: number; authMe: number; files: string[] };

async function openAs(page: Page, path: string, member: unknown, options: { cookieFresh?: boolean } = {}) {
  const server: Server = { cookieFresh: options.cookieFresh ?? true, membership: 0, authMe: 0, files: [] };
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
  await page.route('**/auth/me', async (route) => {
    server.authMe += 1;
    if (!member) return route.fulfill({ status: 401, json: { authenticated: false } });
    // Slow enough for a request that does not wait to be answered first.
    await new Promise((resolve) => setTimeout(resolve, 200));
    server.cookieFresh = true;
    return route.fulfill({ json: { authenticated: true, isAdmin: false, user: { ref: '0123456789ab', name: 'Member', picture: '', email: '', emailVerified: false, accountId: 'sub_member_1' } } });
  });
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/membership') {
      server.membership += 1;
      return route.fulfill({ json: member && server.cookieFresh ? member : SIGNED_OUT });
    }
    if (pathname === '/api/transcribe-accounts') return route.fulfill({ json: { accounts: { 1: true, 2: true } } });
    if (pathname === '/api/transcribe-file') {
      server.files.push(route.request().postDataBuffer()?.toString('latin1') ?? '');
      if (!server.cookieFresh) return route.fulfill({ status: 401, json: { code: 'login_required' } });
      return route.fulfill({ json: { text: 'Hello.', words: [] } });
    }
    return route.fulfill({ status: 500, json: { error: 'test' } });
  });
  await page.addInitScript(() => {
    localStorage.setItem('global_class_ui_lang', 'ko');
    (window as any).__permissionAsks = 0;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => { (window as any).__permissionAsks += 1; throw new DOMException('test', 'NotAllowedError'); },
        enumerateDevices: async () => [],
      },
    });
  });
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  await expect.poll(() => server.membership).toBeGreaterThan(0);
  await page.waitForTimeout(600);
  return server;
}

const toast = (page: Page, text: string) => page.getByTestId('app-toast').filter({ hasText: text });
const permissionAsks = (page: Page) => page.evaluate(() => (window as any).__permissionAsks as number);
const mic = (page: Page) => page.getByTitle(/마이크 켜기/).first();
const LOGIN = '로그인하면 쓸 수 있습니다.';
const OWN_KEY = '무료 회원은 자기 API 키를 넣으면 쓸 수 있습니다.';

async function openSettings(page: Page) {
  await page.getByTestId('profile-toggle').click();
  await page.getByTestId('profile-menu').getByRole('button', { name: '설정', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
}

test.describe('회원 등급과 로그인 만료', () => {
  test('받아쓰기: 만료된 쿠키로 열어도 Plus 회원은 막히지 않는다', async ({ page }) => {
    await openAs(page, '/transcribe', PLUS, { cookieFresh: false });
    await page.getByText('실시간 받아쓰기', { exact: true }).first().click();
    await page.getByText('받아쓰기 시작', { exact: true }).first().click();
    await page.waitForTimeout(500);
    await expect(page.getByText('로그인하면 받아쓰기를 쓸 수 있습니다.')).toHaveCount(0);
  });

  test('인터뷰: 쿠키가 만료돼도 무료 회원에게 로그인하라고 하지 않는다', async ({ page }) => {
    const server = await openAs(page, '/?mode=interview', FREE);
    server.cookieFresh = false;
    await mic(page).click();
    await expect(toast(page, OWN_KEY)).toBeVisible();
    await expect(toast(page, OWN_KEY)).toHaveCount(0, { timeout: 9000 });
    await mic(page).click();
    await expect(toast(page, OWN_KEY)).toBeVisible();
    await expect(toast(page, LOGIN)).toHaveCount(0);
    expect(await permissionAsks(page)).toBe(0);
  });

  test('손님: 등급 확인이 로그인 확인을 더 부르지 않는다', async ({ page }) => {
    const server = await openAs(page, '/?mode=interview', null);
    const before = server.authMe;
    await mic(page).click();
    await expect(toast(page, LOGIN)).toBeVisible();
    await page.waitForTimeout(400);
    expect(server.membership).toBeGreaterThan(1);
    expect(server.authMe).toBe(before);
  });

  test('설정: 1분 뒤 열면 등급을 다시 묻고, 보통으로 열면 키 칸으로 가지 않는다', async ({ page }) => {
    const server = await openAs(page, '/?mode=interview', FREE);
    await mic(page).click();
    await toast(page, OWN_KEY).getByTestId('toast-action').click();
    await expect(page.locator('#user-api-key')).toBeFocused();
    await page.getByRole('button', { name: '설정 닫기' }).first().click();
    await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 61_000; });
    const before = server.membership;
    await openSettings(page);
    await expect.poll(() => server.membership).toBe(before + 1);
    await expect(page.locator('#user-api-key')).not.toBeFocused();
  });

  test('받아쓰기: 파일을 보내다 로그인이 만료되면 같은 파일을 한 번 더 보낸다', async ({ page }) => {
    const server = await openAs(page, '/transcribe', PLUS);
    await page.locator('input[type=file]').first().setInputFiles({ name: 'a.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('ID3-same-file-bytes') });
    server.cookieFresh = false;
    await page.getByText('받아쓰기 시작', { exact: true }).first().click();
    await expect.poll(() => server.files.length).toBe(2);
    for (const body of server.files) expect(body).toContain('ID3-same-file-bytes');
    await page.waitForTimeout(400);
    expect(server.files).toHaveLength(2);
  });

  for (const [code, status, text] of [
    ['login_required', 401, LOGIN],
    ['own_key_required', 403, OWN_KEY],
    ['member_check_failed', 503, '회원 등급을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.'],
  ] as const) {
    test(`인터뷰 글 입력: 서버가 ${code} 로 거절하면 안내가 뜬다`, async ({ page }) => {
      await openAs(page, '/?mode=interview', code === 'login_required' ? null : PLUS);
      await page.route('**/api/translate', (route) => route.fulfill({ status, json: { code } }));
      await page.locator('textarea').first().fill('안녕하세요');
      await page.keyboard.press('Enter');
      await expect(toast(page, text)).toBeVisible();
    });
  }
});
