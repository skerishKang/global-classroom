// Reading aloud uses the browser voice only: no /api/tts request, and a line is
// never read with another language's voice.
import { expect, test, type Page } from '@playwright/test';

type Voice = { lang: string; localService: boolean; name: string };

async function install(page: Page, voices: Voice[]) {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
  await page.route('**/auth/me', (route) => route.fulfill({ status: 401, json: { authenticated: false } }));
  await page.route('**/api/detect-language', (route) => route.fulfill({ status: 200, json: { code: 'ko' } }));
  await page.route('**/api/translate', (route) => route.fulfill({ status: 200, json: { translated: VI_LINE, model: 'qwen' } }));
  await page.route('**/api/tts', (route) => route.fulfill({ status: 500, json: { error: 'must not be called' } }));
  await page.addInitScript((voiceList) => {
    localStorage.setItem('global_class_ui_lang', 'ko');
    localStorage.setItem('global_class_settings', JSON.stringify({ translationModel: 'auto', interviewTargets: ['ko', 'en'] }));
    (window as any).__spoken = [];
    (window as any).__ttsCalls = 0;
    (window as any).__cancels = 0;
    let list = voiceList;
    const listeners = new Set<() => void>();
    const synth = {
      getVoices: () => list,
      addEventListener: (_: string, fn: () => void) => { listeners.add(fn); },
      removeEventListener: (_: string, fn: () => void) => { listeners.delete(fn); },
      speak: (u: any) => {
        (window as any).__spoken.push({ text: u.text, lang: u.lang, voice: u.voice?.lang ?? null });
        setTimeout(() => u.onend?.(), 10);
      },
      cancel: () => { (window as any).__cancels += 1; },
    };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: synth });
    class FakeUtterance {
      text: string; lang = ''; voice: any = null;
      onend: any = null; onerror: any = null;
      constructor(text: string) { this.text = text; }
    }
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, value: FakeUtterance });
    (window as any).__setVoices = (next: Voice[]) => { list = next; listeners.forEach((fn) => fn()); };

  }, voices);
}

const spoken = (page: Page) => page.evaluate(() => (window as any).__spoken as Array<{ text: string; lang: string }>);
const ttsCalls = (page: Page) => page.evaluate(() => (window as any).__ttsCalls as number);

const VI_EN = [
  { lang: 'vi-VN', localService: true, name: 'vi' },
  { lang: 'en-US', localService: true, name: 'en' },
];
const VI_LINE = 'Xin chào. Hôm nay lớp học rất vui.';

async function translateOnce(page: Page, text: string) {
  await page.goto('/classroom', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('header')).toBeVisible();
  await page.getByTestId('text-input-toggle').click();
  await page.locator('#translation-input').fill(text);
  await page.locator('#translation-input').press('Enter');
  await expect(page.getByText(VI_LINE)).toBeVisible();
}

test('한 문장을 번역하고 재생하면 브라우저 목소리로 읽고 /api/tts 는 부르지 않는다', async ({ page }) => {
  await install(page, VI_EN);
  await translateOnce(page, '오늘 수업은 재미있었어요.');
  await page.getByRole('button', { name: '재생' }).first().click();
  await expect.poll(async () => (await spoken(page)).length).toBeGreaterThan(0);
  const list = await spoken(page);
  expect(list.map((u) => u.text).join(' ')).toBe(VI_LINE);
  expect(list[0].lang.toLowerCase()).toMatch(/^vi/);
  expect(await ttsCalls(page)).toBe(0);
});

test('목소리가 없는 언어면 안내만 하고 읽지 않는다', async ({ page }) => {
  await install(page, [{ lang: 'ko-KR', localService: true, name: 'ko' }]);
  await translateOnce(page, '오늘 수업은 재미있었어요.');
  await page.getByRole('button', { name: '재생' }).first().click();
  await expect(page.getByTestId('app-toast').filter({ hasText: '이 기기에는' })).toBeVisible();
  expect(await spoken(page)).toEqual([]);
  expect(await ttsCalls(page)).toBe(0);
});

test('음성 목록이 voiceschanged 뒤에 와도 그 목소리로 읽는다', async ({ page }) => {
  await install(page, []);
  await translateOnce(page, '오늘 수업은 재미있었어요.');
  setTimeout(() => page.evaluate(() => (window as any).__setVoices([{ lang: 'vi-VN', localService: true, name: 'vi' }])).catch(() => {}), 200);
  await page.getByRole('button', { name: '재생' }).first().click();
  await expect.poll(async () => (await spoken(page)).length, { timeout: 5000 }).toBeGreaterThan(0);
  expect((await spoken(page))[0].lang).toBe('vi-VN');
});
