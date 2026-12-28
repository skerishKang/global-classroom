// Interview screen: a single 502 on the first translate request is retried once,
// so the translation still appears without reloading or retyping.
import { expect, test, type Page } from '@playwright/test';

async function install(page: Page) {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
  await page.route('**/auth/me', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: '{"authenticated":false}' }));
  await page.route('**/auth/logout', (route) => route.fulfill({ status: 200, json: { ok: true } }));
  await page.addInitScript(() => {
    localStorage.setItem('global_class_ui_lang', 'ko');
    let translateCalls = 0;
    (window as any).__translateCalls = () => translateCalls;
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
      status, headers: { 'Content-Type': 'application/json' },
    });
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/api/translate')) {
        translateCalls += 1;
        if (translateCalls === 1) return json({ error: 'upstream', detail: 'upstream_timeout' }, 502);
        return json({ translated: 'Hello.' });
      }
      if (url.includes('/api/detect-language')) return json({ code: 'en', confidence: 0.9 });
      if (url.includes('/api/interview-answer')) return json({ shouldAnswer: false, answer: '', language: 'en' });
      if (url.includes('/api/session-metadata')) return json({ title: 'test', summary: 'test' });
      if (url.includes('/api/')) return json({});
      if (url.startsWith('/auth/')) return json({ authenticated: false }, 401);
      return json({});
    };
  });
}

test('인터뷰: 첫 번역 요청이 502여도 다시 시도해 번역이 보인다', async ({ page }) => {
  await install(page);
  await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('header')).toBeVisible();

  const input = page.getByRole('textbox', { name: '인터뷰 텍스트 입력' });
  await input.fill('hello');
  await input.press('Enter');

  await expect(page.getByText('Hello.').first()).toBeVisible({ timeout: 15000 });
  expect(await page.evaluate(() => (window as any).__translateCalls())).toBe(2);
  await expect(page.getByText('번역 오류')).toHaveCount(0);
});
