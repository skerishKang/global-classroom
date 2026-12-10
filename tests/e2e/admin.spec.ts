import { test, expect, type Page } from '@playwright/test';

// Administrator status is decided on the server (GC_ADMIN_SUBS) and reported by /auth/me.
// The browser has no admin list of its own, so these tests stub the server's answer.
// No real account or credential is involved.

const memberBase = { ref: '0123456789ab', name: 'Kim Minseo', picture: '', email: 'member@example.test', emailVerified: true };

async function stubSession(page: Page, isAdmin: boolean) {
  await page.route('**/auth/me', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ authenticated: true, user: memberBase, isAdmin }) }));
}

test.describe('관리자 모드(E2E)', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      try {
        localStorage.clear();
        sessionStorage.clear();
      } catch {
      }
    });

    await page.route('**/api/translate', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ translated: '안녕하세요' }),
      });
    });

    await page.route('**/api/live-token', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ token: 'test-token', expireTime: new Date().toISOString() }),
      });
    });

    await page.route('**/api/detect-language', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'ko', confidence: 0.99 }),
      });
    });

    await page.route('**/api/tts', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ audioBase64: 'AAECAwQ=' }),
      });
    });

    await page.route('**/api/vision', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ originalText: '', translatedText: '' }),
      });
    });

  });

  test('서버가 관리자라고 알려 주면 관리자 모드가 열리고 API 진단 버튼이 동작한다', async ({ page }) => {
    await stubSession(page, true);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const header = page.locator('header');
    const profileMenuButton = header.locator('button').filter({ hasText: /^K$/ });
    await expect(profileMenuButton).toBeVisible({ timeout: 15000 });
    await profileMenuButton.click();

    const adminButton = page.getByRole('button', { name: '관리자 모드' });
    await expect(adminButton).toBeVisible({ timeout: 15000 });
    await adminButton.click();

    const adminDialog = page.getByRole('dialog', { name: '관리자 모드' });
    await expect(adminDialog).toBeVisible();

    await adminDialog.getByRole('button', { name: 'translate' }).click();
    await expect(adminDialog.getByText(/translate:/)).toBeVisible({ timeout: 10000 });

    await adminDialog.getByRole('button', { name: 'detect-language' }).click();
    await expect(adminDialog.getByText(/detect-language:/)).toBeVisible({ timeout: 10000 });

    await adminDialog.getByRole('button', { name: 'live-token' }).click();
    await expect(adminDialog.getByText(/live-token:/)).toBeVisible({ timeout: 10000 });
  });

  test('서버가 관리자라고 알려 주지 않으면 관리자 모드 메뉴가 없다', async ({ page }) => {
    await stubSession(page, false);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const profileMenuButton = page.locator('header').locator('button').filter({ hasText: /^K$/ });
    await expect(profileMenuButton).toBeVisible({ timeout: 15000 });
    await profileMenuButton.click();
    await expect(page.getByRole('button', { name: '로그아웃' })).toBeVisible();
    await expect(page.getByRole('button', { name: '관리자 모드' })).toHaveCount(0);
  });

  test('브라우저가 관리자 이메일을 알아도(주소·저장소 조작) 관리자가 되지 않는다', async ({ page }) => {
    await stubSession(page, false);
    await page.addInitScript(() => {
      try {
        localStorage.setItem('VITE_ADMIN_EMAIL', 'member@example.test');
        localStorage.setItem('isAdmin', 'true');
      } catch {
      }
    });
    await page.goto('/?isAdmin=1&admin=true', { waitUntil: 'domcontentloaded' });
    const profileMenuButton = page.locator('header').locator('button').filter({ hasText: /^K$/ });
    await expect(profileMenuButton).toBeVisible({ timeout: 15000 });
    await profileMenuButton.click();
    await expect(page.getByRole('button', { name: '관리자 모드' })).toHaveCount(0);
  });
});
