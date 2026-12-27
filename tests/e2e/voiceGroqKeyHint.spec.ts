// #132 follow-up: a browser that has a Gemini key (personal or class) but no Groq
// key may only use its own keys, so the last speech fallback cannot run. The
// screen says that instead of asking for an administrator.
import { expect, test, type Page } from '@playwright/test';

const GEMINI_KEY = 'FREEPI_GEMINI_KEY_PLACEHOLDER';
const GROQ_KEY = 'FREEPI_GROQ_KEY_PLACEHOLDER';

const MESSAGE = {
  ko: '이 브라우저에서는 음성 인식에 Groq 키도 필요합니다. 설정에서 개인 Groq 키를 넣어 주세요.',
  en: 'In this browser, speech recognition also needs a Groq key. Add your personal Groq key in Settings.',
  ru: 'В этом браузере для распознавания речи нужен также ключ Groq. Добавьте личный ключ Groq в настройках.',
  ar: 'في هذا المتصفح يحتاج التعرّف على الكلام أيضًا إلى مفتاح Groq. أضف مفتاح Groq الشخصي في الإعدادات.',
} as const;
type Lang = keyof typeof MESSAGE;

const MIC_ON = {
  ko: '마이크 켜기',
  en: 'Turn on mic',
  ru: 'Включить микрофон',
  ar: 'تشغيل الميكروفون',
} as const;

type Options = { lang?: Lang; geminiKey?: string; groqKey?: string; signedIn?: boolean };

/**
 * Every request is answered locally: the Live API socket fails at once, the
 * browser has no speech recognition, and only /api/transcribe is counted.
 */
async function install(page: Page, options: Options = {}) {
  const lang = options.lang ?? 'ko';
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
  await page.route('**/auth/me', (route) => route.fulfill({
    status: options.signedIn ? 200 : 401,
    contentType: 'application/json',
    body: JSON.stringify(options.signedIn
      ? { authenticated: true, isAdmin: false, user: { ref: '0123456789ab', name: 'Student', picture: '', email: 'student@example.test', emailVerified: true, accountId: 'sub_1' } }
      : { authenticated: false }),
  }));
  await page.route('**/auth/logout', (route) => route.fulfill({ status: 200, json: { ok: true } }));
  await page.addInitScript(({ code, geminiKey, groqKey }) => {
    localStorage.setItem('global_class_ui_lang', code);
    localStorage.setItem('global_class_settings', JSON.stringify({
      userApiKey: geminiKey, userGroqApiKey: groqKey, savedApiKeys: [],
      driveBackupMode: 'manual', audioCacheEnabled: true, recordOriginalEnabled: false,
      audioInputMode: 'mic', interviewTargets: ['ko', 'en'],
    }));

    const realFetch = window.fetch.bind(window);
    (window as any).__apiLog = [];
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
      status, headers: { 'Content-Type': 'application/json' },
    });
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const kind = url.includes('/api/') ? url.split('/api/')[1].split('?')[0] : url;
      (window as any).__apiLog.push({ kind, method: init?.method || 'GET' });
      if (url.includes('/api/live-token')) {
        const status = (window as any).__liveTokenStatus || 200;
        const body = (window as any).__liveTokenBody || { token: ['fake','live','tok'].join('-') };
        return json(body, status);
      }
      if (url.includes('/api/transcribe')) return json({ text: '안녕하세요' });
      if (url.includes('/api/translate')) return json({ translated: 'Hello.', provider: 'test' });
      if (url.includes('/api/detect-language')) return json({ code: 'ko', confidence: 0.9 });
      if (url.includes('/api/interview-answer')) return json({ shouldAnswer: false, answer: '', language: 'ko' });
      if (url.includes('/api/session-metadata')) return json({ title: 'test', summary: 'test' });
      if (url.includes('/api/')) return json({});
      return realFetch(input, init);
    };

    // The Live API socket fails immediately, so the Gemini stage cannot start.
    class FailingSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = 0;
      onopen: ((event: unknown) => void) | null = null;
      onmessage: ((event: unknown) => void) | null = null;
      onerror: ((event: unknown) => void) | null = null;
      onclose: ((event: unknown) => void) | null = null;
      constructor(readonly url: string) {
        window.setTimeout(() => {
          this.readyState = 3;
          this.onerror?.({ type: 'error' });
          this.onclose?.({ code: 1006, wasClean: false });
        }, 10);
      }
      send() { /* nothing to send */ }
      close() { this.readyState = 3; }
    }
    (window as any).WebSocket = FailingSocket;

    Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: undefined });
    Object.defineProperty(window, 'webkitSpeechRecognition', { configurable: true, value: undefined });

    const silentStream = () => {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const dest = ctx.createMediaStreamDestination();
      osc.connect(dest);
      osc.start();
      return dest.stream;
    };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => silentStream(), enumerateDevices: async () => [] },
    });
    let recorded = 0;
    class QuickMediaRecorder {
      static isTypeSupported() { return true; }
      state: RecordingState = 'inactive';
      mimeType = 'audio/webm';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;
      constructor(_stream: MediaStream, opts?: MediaRecorderOptions) {
        if (opts?.mimeType) this.mimeType = opts.mimeType;
      }
      start() {
        this.state = 'recording';
        recorded += 1;
        // One short chunk per cycle keeps the test quick without an endless loop.
        if (recorded <= 3) {
          window.setTimeout(() => { if (this.state === 'recording') this.stop(); }, 120);
        }
      }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['fake-audio'], { type: this.mimeType }) } as BlobEvent);
        this.onstop?.();
      }
    }
    Object.defineProperty(window, 'MediaRecorder', { configurable: true, value: QuickMediaRecorder });
  }, { code: lang, geminiKey: options.geminiKey || '', groqKey: options.groqKey || '' });
}

const apiLog = (page: Page) => page.evaluate(() => (window as any).__apiLog as Array<{ kind: string; method: string }>);

const startMic = async (page: Page, lang: Lang = 'ko') => {
  await page.getByTitle(MIC_ON[lang]).first().click();
};

test.describe('Groq 키가 없을 때의 음성 인식 안내', () => {
  test('인터뷰: Gemini 키만 있으면 /api/transcribe 를 부르지 않고 새 안내를 보인다', async ({ page }) => {
    await install(page, { geminiKey: GEMINI_KEY });
    await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('header')).toBeVisible();
    await startMic(page);
    await expect(page.getByText(MESSAGE.ko).first()).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(1500);
    expect((await apiLog(page)).some((entry) => entry.kind === 'transcribe')).toBe(false);
    await expect(page.getByText('음성 인식에 필요한 키가 설정되지 않았습니다')).toHaveCount(0);
  });

  test('통역: Gemini 키만 있으면 /api/transcribe 를 부르지 않고 새 안내를 보인다', async ({ page }) => {
    await install(page, { geminiKey: GEMINI_KEY });
    await page.goto('/classroom', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('header')).toBeVisible();
    await startMic(page);
    await expect(page.getByText(MESSAGE.ko).first()).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(1500);
    expect((await apiLog(page)).some((entry) => entry.kind === 'transcribe')).toBe(false);
  });

  test('인터뷰: Groq 키가 있으면 지금처럼 /api/transcribe 를 부른다', async ({ page }) => {
    await install(page, { geminiKey: GEMINI_KEY, groqKey: GROQ_KEY });
    await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('header')).toBeVisible();
    await startMic(page);
    await expect.poll(async () => (await apiLog(page)).some((entry) => entry.kind === 'transcribe'), { timeout: 20000 })
      .toBe(true);
    await expect(page.getByText(MESSAGE.ko)).toHaveCount(0);
  });

  test('통역: Groq 키가 있으면 지금처럼 /api/transcribe 를 부른다', async ({ page }) => {
    await install(page, { geminiKey: GEMINI_KEY, groqKey: GROQ_KEY });
    await page.goto('/classroom', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('header')).toBeVisible();
    await startMic(page);
    await expect.poll(async () => (await apiLog(page)).some((entry) => entry.kind === 'transcribe'), { timeout: 20000 })
      .toBe(true);
    await expect(page.getByText(MESSAGE.ko)).toHaveCount(0);
  });

  test('인터뷰: 키가 하나도 없으면 지금처럼 /api/transcribe 를 부른다', async ({ page }) => {
    await install(page);
    await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('header')).toBeVisible();
    await startMic(page);
    await expect.poll(async () => (await apiLog(page)).some((entry) => entry.kind === 'transcribe'), { timeout: 20000 })
      .toBe(true);
    await expect(page.getByText(MESSAGE.ko)).toHaveCount(0);
  });
});

for (const lang of ['ko', 'en', 'ru', 'ar'] as const) {
  for (const screen of ['interview', 'classroom'] as const) {
    test(`${lang} ${screen}: 폭 360 에서 새 안내가 넘치지 않는다`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 800 });
      await install(page, { lang, geminiKey: GEMINI_KEY });
      await page.goto(screen === 'interview' ? '/?mode=interview' : '/classroom', { waitUntil: 'domcontentloaded' });
      await expect(page.locator('header')).toBeVisible();
      await startMic(page, lang);
      const notice = page.getByText(MESSAGE[lang]).first();
      await expect(notice).toBeVisible({ timeout: 15000 });
      const metrics = await page.evaluate((text) => {
        const nodes = Array.from(document.querySelectorAll('p, div, span')) as HTMLElement[];
        const hit = nodes.filter((el) => el.textContent?.includes(text) && el.getBoundingClientRect().width > 0)
          .sort((a, b) => a.getBoundingClientRect().width - b.getBoundingClientRect().width)[0];
        if (!hit) return null;
        const box = hit.getBoundingClientRect();
        return {
          inside: box.left >= -1 && box.right <= window.innerWidth + 1,
          clipped: hit.scrollWidth > hit.clientWidth + 1,
        };
      }, MESSAGE[lang]);
      expect(metrics, `${lang} ${screen} measure`).not.toBeNull();
      expect(metrics!.inside, `${lang} ${screen} outside viewport`).toBe(true);
      expect(metrics!.clipped, `${lang} ${screen} clipped`).toBe(false);
    });
  }
}


const REJECTED = '개인 키를 사용할 수 없습니다. 설정에서 키를 확인해 주세요.';

async function addGroqKey(page: Page, screen: 'interview' | 'classroom') {
  if (screen === 'interview') {
    await page.getByRole('button', { name: '인터뷰 설정', exact: true }).click();
  } else {
    await page.getByTestId('profile-toggle').click();
    await page.getByTestId('profile-menu').getByRole('button', { name: '설정', exact: true }).click();
  }
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ state: 'visible' });
  await dialog.locator('#user-groq-api-key').fill(GROQ_KEY);
  await page.getByRole('button', { name: '설정 닫기', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
}

for (const screen of ['interview', 'classroom'] as const) {
  test(`${screen}: 틀린 키면 개인 키 안내, 다른 실패면 Groq 안내, Groq 키를 넣으면 다시 부른다`, async ({ page }) => {
    await install(page, { geminiKey: GEMINI_KEY, signedIn: screen === 'classroom' });
    await page.goto(screen === 'interview' ? '/?mode=interview' : '/classroom', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('header')).toBeVisible();

    // 1) The token answer is a refused key: the existing personal-key notice, no Groq step.
    await page.evaluate(() => {
      (window as any).__liveTokenStatus = 401;
      (window as any).__liveTokenBody = { error: 'refused', code: 'user_key_rejected' };
    });
    await startMic(page);
    await expect(page.getByText(REJECTED).first()).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(800);
    expect((await apiLog(page)).some((entry) => entry.kind === 'transcribe')).toBe(false);

    // 2) A different failure after it must show the Groq hint, not the old reason.
    await page.evaluate(() => {
      (window as any).__liveTokenStatus = 500;
      (window as any).__liveTokenBody = { error: 'server error' };
    });
    await startMic(page);
    await expect(page.getByText(MESSAGE.ko).first()).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(800);
    expect((await apiLog(page)).some((entry) => entry.kind === 'transcribe')).toBe(false);

    // 3) Adding the Groq key makes the Groq step run again.
    await addGroqKey(page, screen);
    const before = (await apiLog(page)).filter((entry) => entry.kind === 'transcribe').length;
    await startMic(page);
    await expect.poll(async () => (await apiLog(page)).filter((entry) => entry.kind === 'transcribe').length, { timeout: 20000 })
      .toBeGreaterThan(before);
  });
}
