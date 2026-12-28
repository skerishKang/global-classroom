// Read-all, auto-read and the language each line is read in.
import { expect, test, type Page } from '@playwright/test';

const LINES: Record<string, { from: string; translated: string }> = {
  '첫째 줄': { from: 'ko', translated: 'Xin chào các bạn.' },
  '둘째 줄': { from: 'ko', translated: 'Hôm nay trời đẹp.' },
  '셋째 줄': { from: 'ko', translated: 'Tạm biệt nhé.' },
  'Cảm ơn': { from: 'vi', translated: '고맙습니다.' },
};

async function open(page: Page, voices: string[]) {
  const server = { tts: 0 };
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
  await page.route('**/auth/me', (route) => route.fulfill({ status: 401, json: { authenticated: false } }));
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const { pathname } = new URL(route.request().url());
    const body = route.request().postData() ?? '';
    const line = Object.entries(LINES).find(([text]) => body.includes(text))?.[1];
    if (pathname === '/api/tts') server.tts += 1;
    if (pathname === '/api/membership') return route.fulfill({ json: { gate: false } });
    if (pathname === '/api/detect-language') return route.fulfill({ json: { code: line?.from ?? 'ko' } });
    if (pathname === '/api/translate') return route.fulfill({ json: { translated: line?.translated ?? '?' } });
    return route.fulfill({ status: 500, json: {} });
  });
  await page.addInitScript((langs) => {
    const w = window as any;
    localStorage.setItem('global_class_ui_lang', 'ko');
    w.__spoken = [];
    w.__duration = 100;
    let current: any = null;
    const list = langs.map((lang: string) => ({ lang, localService: true, name: lang }));
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
      getVoices: () => list,
      addEventListener: () => {},
      removeEventListener: () => {},
      speak: (u: any) => {
        w.__spoken.push(`${u.lang} ${u.text}`);
        current = u;
        u.timer = setTimeout(() => { if (current === u) current = null; u.onend?.(); }, w.__duration);
      },
      cancel: () => {
        const u = current;
        if (!u) return;
        current = null;
        clearTimeout(u.timer);
        setTimeout(() => u.onerror?.({ error: 'interrupted' }), 0);
      },
    } });
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, value: class { text: string; constructor(text: string) { this.text = text; } } });
  }, voices);
  await page.goto('/classroom', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('header')).toBeVisible();
  await page.getByTestId('text-input-toggle').click();
  return server;
}

async function say(page: Page, text: string) {
  await page.locator('#translation-input').fill(text);
  await page.locator('#translation-input').press('Enter');
  await expect(page.getByText(LINES[text].translated, { exact: true })).toBeVisible();
}

const spoken = (page: Page) => page.evaluate(() => (window as any).__spoken as string[]);
const noVoice = (page: Page) => page.getByTestId('app-toast').filter({ hasText: '목소리가 없어' });

test('전체 듣기는 모든 줄을 차례로 읽고 서버 음성을 부르지 않는다', async ({ page }) => {
  const server = await open(page, ['ko-KR', 'en-US', 'vi-VN']);
  for (const text of ['첫째 줄', '둘째 줄', '셋째 줄']) await say(page, text);
  await page.getByRole('button', { name: '전체 듣기' }).first().click();
  await expect.poll(() => spoken(page), { timeout: 8000 }).toEqual([
    'vi-VN Xin chào các bạn.', 'vi-VN Hôm nay trời đẹp.', 'vi-VN Tạm biệt nhé.',
  ]);
  expect(server.tts).toBe(0);
});

test('전체 듣기 도중 정지를 누르면 다음 줄로 넘어가지 않는다', async ({ page }) => {
  await open(page, ['vi-VN']);
  for (const text of ['첫째 줄', '둘째 줄']) await say(page, text);
  await page.evaluate(() => { (window as any).__duration = 5000; });
  await page.getByRole('button', { name: '전체 듣기' }).first().click();
  await page.getByRole('button', { name: '정지' }).first().click();
  await page.waitForTimeout(1200);
  expect(await spoken(page)).toHaveLength(1);
  await expect(page.getByRole('button', { name: '정지' })).toHaveCount(0);
});

test('자동 읽기는 번역 언어의 목소리로 읽는다', async ({ page }) => {
  await open(page, ['ko-KR', 'en-US', 'vi-VN']);
  await page.getByTitle('자동 읽기 켜기').first().click();
  await say(page, '첫째 줄');
  await expect.poll(() => spoken(page)).toEqual(['vi-VN Xin chào các bạn.']);
});

test('상대가 출력 언어로 말해 한국어로 번역된 줄은 한국어로 읽는다', async ({ page }) => {
  await open(page, ['ko-KR', 'en-US', 'vi-VN']);
  await say(page, 'Cảm ơn');
  await page.getByRole('button', { name: '재생' }).first().click();
  await expect.poll(() => spoken(page)).toEqual(['ko-KR 고맙습니다.']);
});

test('목소리 없음 안내: 재생은 누를 때마다, 전체 듣기는 언어마다 한 번', async ({ page }) => {
  await open(page, ['ko-KR']);
  for (const text of ['첫째 줄', '둘째 줄']) await say(page, text);
  for (let i = 0; i < 2; i += 1) {
    await page.getByRole('button', { name: '재생' }).first().click();
    await expect(noVoice(page)).toHaveCount(1);
    await expect(noVoice(page)).toHaveCount(0, { timeout: 10000 });
  }
  await page.getByRole('button', { name: '전체 듣기' }).first().click();
  await expect(noVoice(page)).toHaveCount(1);
  await page.waitForTimeout(1500);
  await expect(noVoice(page)).toHaveCount(1);
  expect(await spoken(page)).toEqual([]);
});
