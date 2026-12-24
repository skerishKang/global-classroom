import { test, expect, type Page } from '@playwright/test';

// PADIEM sign-in UI. The /auth/* routes are served by Pages Functions, so the
// dev server has none: every answer here is a page.route stub. No real account
// or credential is involved.

const member = { authenticated: true, user: { ref: '0123456789ab', name: 'Kim Minseo', picture: '', email: 'member@example.test', emailVerified: true } };

async function stubSession(page: Page, state: 'in' | 'out') {
  const calls: { logout: number; loginStarts: string[] } = { logout: 0, loginStarts: [] };
  await page.route('**/auth/me', (route) =>
    route.fulfill(state === 'in'
      ? { status: 200, contentType: 'application/json', body: JSON.stringify(member) }
      : { status: 401, contentType: 'application/json', body: JSON.stringify({ authenticated: false }) }));
  await page.route('**/auth/logout', (route) => {
    calls.logout += 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, revoked: true }) });
  });
  await page.route('**/auth/login**', (route) => {
    calls.loginStarts.push(new URL(route.request().url()).search);
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>stub: PADIEM login</body></html>' });
  });
  return calls;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    // Once per tab, so what the app saves survives a round trip to the login page.
    if (window.name === 'storage-cleared') return;
    window.name = 'storage-cleared';
    localStorage.clear();
    sessionStorage.clear();
  });
});

test('머리줄 로그인은 중간 창 없이 서버 로그인 경로로 바로 이동한다', async ({ page }) => {
  const calls = await stubSession(page, 'out');
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('header').getByRole('button', { name: /로그인|Login/ }).click();
  await page.waitForURL('**/auth/login**');
  expect(calls.loginStarts).toEqual(['?next=%2F']);
});

for (const [path, next] of [['/', '?next=%2F'], ['/interview', '?next=%2Finterview']] as const) {
  test(`로그인이 필요한 내보내기도 바로 이동하고 지금 화면(${path})으로 돌아온다`, async ({ page }) => {
    const calls = await stubSession(page, 'out');
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    await page.locator('header').getByRole('button', { name: /내보내기/ }).click();
    await page.getByRole('button', { name: 'Google Drive 백업', exact: true }).click();
    await page.waitForURL('**/auth/login**');
    expect(calls.loginStarts).toEqual([next]);
  });
}

test('로그인하러 가기 전 대화는 이 브라우저의 기록에 남는다', async ({ page }) => {
  await stubSession(page, 'out');
  await page.route('**/api/detect-language', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 'ko' }) }));
  await page.route('**/api/translate', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ translated: 'Kept translation' }) }));
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const mic = page.getByTitle(/마이크 켜기/).first();
  await mic.hover();
  await page.mouse.down();
  await page.waitForTimeout(900);
  await page.mouse.up();
  const input = page.locator('#translation-input');
  await input.fill('로그인 전에 쓴 문장');
  await input.press('Enter');
  await expect(page.getByText('Kept translation')).toBeVisible();

  await page.locator('header').getByRole('button', { name: /로그인|Login/ }).click();
  await page.waitForURL('**/auth/login**');
  // Like any reload, coming back opens a new conversation; the previous one is in the history.
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).toContain('로그인 전에 쓴 문장');
});

test('로그인 실패로 돌아오면 안내와 다시 로그인 단추만 보여 주고 주소의 오류 표지를 지운다', async ({ page }) => {
  const calls = await stubSession(page, 'out');
  await page.goto('/?login_error=denied', { waitUntil: 'domcontentloaded' });
  const dialog = page.getByRole('dialog', { name: '로그인' });
  await expect(dialog.getByRole('alert')).toHaveText('로그인이 취소되었어요.');
  await expect(dialog.getByRole('button')).toHaveText(['다시 로그인', 'Cancel']);
  await expect(page).toHaveURL(/\/$/);

  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await page.goto('/?login_error=unavailable', { waitUntil: 'domcontentloaded' });
  await dialog.getByRole('button', { name: '다시 로그인' }).click();
  await page.waitForURL('**/auth/login**');
  expect(calls.loginStarts).toEqual(['?next=%2F']);
});

test('알 수 없는 오류 코드는 무시한다', async ({ page }) => {
  await stubSession(page, 'out');
  await page.goto('/?login_error=%3Cscript%3E', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('dialog', { name: '로그인' })).toHaveCount(0);
});

test('서버 세션이 있으면 로그인한 회원으로 보이고 로그아웃은 서버를 부른다', async ({ page }) => {
  const calls = await stubSession(page, 'in');
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const header = page.locator('header');
  await expect(header.getByRole('button', { name: /로그인|Login/ })).toHaveCount(0, { timeout: 10000 });

  const profile = header.locator('button').filter({ hasText: /^K$/ });
  await expect(profile).toBeVisible();
  await profile.click();
  await expect(page.getByText('Kim Minseo')).toBeVisible();
  await expect(page.getByText('member@example.test')).toBeVisible();

  await page.getByRole('button', { name: '로그아웃' }).click();
  await expect.poll(() => calls.logout).toBe(1);
  await expect(header.getByRole('button', { name: /로그인|Login/ })).toBeVisible();
});

test('설정에 내 계정 번호가 보이고 복사된다', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const accountId = 'sub_e2e-member-1';
  await page.route('**/auth/me', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ ...member, user: { ...member.user, accountId } }),
  }));
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('header').locator('button').filter({ hasText: /^K$/ }).click();
  await page.getByRole('button', { name: '설정', exact: true }).click();

  const row = page.getByTestId('account-number-row');
  await expect(row).toContainText('내 계정 번호');
  await expect(row).toContainText(accountId);
  await row.getByRole('button', { name: '내 계정 번호 복사' }).click();
  await expect(row).toContainText('복사됨');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(accountId);
  // Display only: the number is not kept in browser storage.
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain(accountId);
});

const A = { authenticated: true, user: { ref: 'aaaaaaaaaaaa', name: 'Member A', picture: '', email: 'a@example.test', emailVerified: true }, isAdmin: false };

test('다른 회원이 남긴 Google 토큰은 버리고, Drive 내보내기는 Google 연결을 다시 요구한다', async ({ page }) => {
  await page.route('**/auth/me', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(A) }));
  await page.addInitScript(() => {
    // left behind by member "bbbbbbbbbbbb" on a shared computer
    sessionStorage.setItem('google_access_token', 'someone-elses-token');
    sessionStorage.setItem('google_access_token_owner', 'bbbbbbbbbbbb');
  });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('header').locator('button').filter({ hasText: /^M$/ })).toBeVisible({ timeout: 10000 });
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('google_access_token'))).toBeNull();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('google_access_token_owner'))).toBeNull();

  await page.locator('header').getByRole('button', { name: /내보내기/ }).click();
  await page.getByRole('button', { name: 'Google Drive 백업', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Google 계정 연결' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: '다시 로그인' })).toHaveCount(0); // already signed in: only the connector
});

for (const [item, exact] of [['Google Drive 백업', true], ['Classroom 제출', false]] as const) {
  test(`인터뷰 화면에서도 로그인한 회원의 ${item}은 다시 로그인하지 않고 Google 연결을 연다`, async ({ page }) => {
    const calls = await stubSession(page, 'in');
    const session = page.waitForResponse('**/auth/me');
    await page.goto('/interview', { waitUntil: 'domcontentloaded' });
    await session;
    await page.locator('header').getByRole('button', { name: /내보내기/ }).click();
    await page.getByRole('button', { name: item, exact }).click();

    await expect(page.getByRole('dialog', { name: 'Google 계정 연결' })).toBeVisible();
    await expect(page).toHaveURL(/\/interview$/);
    expect(calls.loginStarts).toEqual([]);
  });
}

test('PADIEM 로그인이 없으면 남아 있던 Google 토큰도 버린다', async ({ page }) => {
  await page.route('**/auth/me', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ authenticated: false }) }));
  await page.addInitScript(() => {
    sessionStorage.setItem('google_access_token', 'orphan-token');
    sessionStorage.setItem('google_access_token_owner', 'aaaaaaaaaaaa');
  });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('header').getByRole('button', { name: /로그인|Login/ })).toBeVisible({ timeout: 10000 });
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('google_access_token'))).toBeNull();
});

test('로그아웃하면 Google 토큰도 지워진다', async ({ page }) => {
  await page.route('**/auth/me', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(A) }));
  await page.route('**/auth/logout', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, revoked: true }) }));
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      sessionStorage.setItem('google_access_token', 'my-token');
      sessionStorage.setItem('google_access_token_owner', 'aaaaaaaaaaaa');
    }
  });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const profile = page.locator('header').locator('button').filter({ hasText: /^M$/ });
  await expect(profile).toBeVisible({ timeout: 10000 });
  expect(await page.evaluate(() => sessionStorage.getItem('google_access_token'))).toBe('my-token'); // same member: kept
  await profile.click();
  await page.getByRole('button', { name: '로그아웃' }).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('google_access_token'))).toBeNull();
});
