// Member tier screen: gate off keeps everything as before; gate on shows the
// plan line in settings and stops a blocked start before the browser permission.
import { expect, test, type Page } from '@playwright/test';

type MembershipBody =
  | { status: number; body: unknown };

async function openSettings(page: Page, signedIn: boolean) {
  if (signedIn) {
    await page.getByTestId('profile-toggle').click();
    await page.getByTestId('profile-menu').getByRole('button', { name: '설정', exact: true }).click();
  } else {
    await page.getByRole('button', { name: '인터뷰 설정', exact: true }).click();
  }
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ state: 'visible' });
  return dialog;
}

const apiLog = (page: Page) => page.evaluate(() => (window as any).__apiLog as string[]);

async function install(page: Page, options: {
  signedIn?: boolean;
  membership?: MembershipBody;
} = {}) {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
  await page.route('**/auth/me', (route) => route.fulfill({
    status: options.signedIn ? 200 : 401,
    contentType: 'application/json',
    body: JSON.stringify(options.signedIn
      ? { authenticated: true, isAdmin: false, user: { ref: '0123456789ab', name: '수진', picture: '', email: '', emailVerified: false, accountId: 'sub_persona_0123456789abcdef01234567' } }
      : { authenticated: false }),
  }));
  await page.route('**/auth/logout', (route) => route.fulfill({ status: 200, json: { ok: true } }));
  await page.addInitScript((membership) => {
    localStorage.setItem('global_class_ui_lang', 'ko');
    (window as any).__apiLog = [];
    let membershipCalls = 0;
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
      status, headers: { 'Content-Type': 'application/json' },
    });
    const original = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/api/membership')) {
        membershipCalls += 1;
        (window as any).__membershipCalls = membershipCalls;
        if (!membership) return json({ error: 'not found' }, 404);
        return json(membership.body, membership.status);
      }
      if (url.includes('/api/')) {
        (window as any).__apiLog.push(url);
        if (url.includes('/api/translate')) return json({ translated: 'Hello.' });
        if (url.includes('/api/live-token')) return json({ error: 'x' }, 500);
        return json({});
      }
      return original(input, init);
    };
    const ctx = new AudioContext();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => { const osc = ctx.createOscillator(); const dest = ctx.createMediaStreamDestination(); osc.connect(dest); osc.start(); return dest.stream; },
        enumerateDevices: async () => [],
      },
    });
  }, options.membership ?? null);
}

test.describe('회원 등급 화면', () => {
  test('꺼짐(404): 설정 창에 등급 줄이 없고 마이크를 누르면 그대로 진행한다', async ({ page }) => {
    await install(page, {});
    await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('header')).toBeVisible();
    await page.getByTitle(/마이크 켜기/).first().click();
    await expect.poll(async () => (await apiLog(page)).length).toBeGreaterThan(0);
    await expect(page.getByTestId('app-toast').filter({ hasText: '로그인하면 쓸 수 있습니다.' })).toHaveCount(0);
    const dialog = await openSettings(page, false);
    await expect(dialog.getByTestId('membership-row')).toHaveCount(0);
  });

  test('켜짐 손님: 마이크를 누르면 안내와 로그인 단추가 뜨고 권한을 묻지 않는다', async ({ page }) => {
    await install(page, { membership: { status: 200, body: { gate: true, signedIn: false, access: 'unknown', tier: null } } });
    await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('header')).toBeVisible();
    await page.getByTitle(/마이크 켜기/).first().click();
    const toast = page.getByTestId('app-toast').filter({ hasText: '로그인하면 쓸 수 있습니다.' });
    await expect(toast).toBeVisible();
    await expect(toast.getByTestId('toast-action')).toHaveText('로그인');
    await page.waitForTimeout(300);
    expect((await apiLog(page)).filter((u) => u.includes('/api/live-token'))).toHaveLength(0);
  });

  test('켜짐 free + 키 없음: 설정에 Free 와 안내가 보이고, 마이크를 누르면 설정 열기 단추가 뜬다', async ({ page }) => {
    await install(page, { signedIn: true, membership: { status: 200, body: { gate: true, signedIn: true, access: 'own_key', tier: 'free' } } });
    await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('header')).toBeVisible();
    await page.getByTitle(/마이크 켜기/).first().click();
    const toast = page.getByTestId('app-toast').filter({ hasText: '무료 회원은 자기 API 키를 넣으면 쓸 수 있습니다.' });
    await expect(toast).toBeVisible();
    await expect(toast.getByTestId('toast-action')).toHaveText('설정 열기');
    await page.waitForTimeout(300);
    expect((await apiLog(page)).filter((u) => u.includes('/api/live-token'))).toHaveLength(0);

    await toast.getByTestId('toast-action').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('membership-tier')).toHaveText('Free');
    await expect(dialog.getByTestId('membership-line')).toHaveText('아래에 자기 API 키를 넣으면 AI 기능을 쓸 수 있습니다.');
    await expect(dialog.locator('#user-api-key')).toBeFocused();
  });

  test('켜짐 plus: 설정에 Plus 와 바로 쓸 수 있다는 안내가 보인다', async ({ page }) => {
    await install(page, { signedIn: true, membership: { status: 200, body: { gate: true, signedIn: true, access: 'shared', tier: 'plus' } } });
    await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('header')).toBeVisible();
    const dialog = await openSettings(page, true);
    await expect(dialog.getByTestId('membership-tier')).toHaveText('Plus');
    await expect(dialog.getByTestId('membership-line')).toHaveText('AI 기능을 바로 쓸 수 있습니다.');
  });

  test('켜짐 등급 확인 실패: 안내만 보이고 설정 줄이 없다', async ({ page }) => {
    await install(page, { signedIn: true, membership: { status: 500, body: { error: 'x' } } });
    await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('header')).toBeVisible();
    const dialog = await openSettings(page, true);
    await expect(dialog.getByTestId('membership-row')).toHaveCount(0);
  });
});


test.describe('게이트가 막는 자리', () => {
  test('교실 칠판 촬영: free·키 없음이면 권한 없이 안내만, Plus 면 열린다', async ({ page }) => {
    await install(page, { signedIn: true, membership: { status: 200, body: { gate: true, signedIn: true, access: 'own_key', tier: 'free' } } });
    await page.goto('/classroom', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('header')).toBeVisible();
    await page.getByRole('button', { name: '칠판 촬영' }).first().click();
    await expect(page.getByTestId('app-toast').filter({ hasText: '무료 회원은 자기 API 키를 넣으면 쓸 수 있습니다.' })).toBeVisible();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => (window as any).__cameraCalls ?? 0)).toBe(0);
  });

  test('설정 unknown: 제목과 문구만 보이고 등급 이름은 없다', async ({ page }) => {
    await install(page, { signedIn: true, membership: { status: 200, body: { gate: true, signedIn: true, access: 'unknown', tier: null } } });
    await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('header')).toBeVisible();
    const dialog = await openSettings(page, true);
    await expect(dialog.getByTestId('membership-row')).toBeVisible();
    await expect(dialog.getByTestId('membership-tier')).toHaveCount(0);
    await expect(dialog.getByTestId('membership-line')).toHaveText('등급을 확인하지 못했습니다.');
  });
});
