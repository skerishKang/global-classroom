// #132 (2nd round): the transcription page uses a personal or class key like the
// other AI screens, and a refused key is named in every screen that can meet it.
import { expect, test, type Page } from '@playwright/test';

const GEMINI_KEY = 'FREEPI_GEMINI_KEY_PLACEHOLDER';

test.use({ launchOptions: { args: ['--use-fake-ui-for-media-stream'] } });
const REJECTED_TEXT = {
  ko: '개인 키를 사용할 수 없습니다. 설정에서 키를 확인해 주세요.',
  en: 'Your personal key can’t be used. Check the key in Settings.',
  ru: 'Не удаётся использовать личный ключ. Проверьте ключ в настройках.',
  ar: 'تعذّر استخدام مفتاحك الشخصي. تحقّق من المفتاح في الإعدادات.',
} as const;
type Lang = keyof typeof REJECTED_TEXT;
const INTERVIEW_INPUT = {
  ko: '인터뷰 텍스트 입력',
  en: 'Interview text input',
  ru: 'Ввод текста интервью',
  ar: 'إدخال نص المقابلة',
} as const;

const ADMIN = {
  authenticated: true,
  isAdmin: true,
  user: { ref: '0123456789ab', name: 'Admin', picture: '', email: 'admin@example.test', emailVerified: true, accountId: 'sub_admin_1' },
};

type Options = {
  lang?: Lang;
  signedIn?: boolean;
  admin?: boolean;
  key?: string;
  /** 'system' lets the interview screen surface a fatal speech error. */
  audioInputMode?: 'mic' | 'system';
  accounts?: { '1': boolean; '2': boolean };
  /** Response for /api/translate. */
  translate?: { status: number; body: unknown };
  /** Response for /api/live-token. */
  liveToken?: { status: number; body: unknown };
  /** Response for /api/transcribe-file. */
  transcribeFile?: { status: number; body: unknown };
};

/**
 * Every request is answered here from the start: nothing reaches a real address,
 * and every call is recorded with the headers it actually carried.
 */
async function installApi(page: Page, options: Options = {}) {
  const lang = options.lang ?? 'ko';
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
  await page.route('**/auth/me', (route) => route.fulfill({
    status: options.admin || options.signedIn ? 200 : 401,
    contentType: 'application/json',
    body: JSON.stringify(options.admin ? ADMIN : options.signedIn
      ? { authenticated: true, isAdmin: false, user: { ref: '1', name: 'Student', picture: '', email: 'student@example.test', emailVerified: true, accountId: 'sub_1' } }
      : { authenticated: false }),
  }));
  await page.route('**/auth/logout', (route) => route.fulfill({ status: 200, json: { ok: true } }));
  await page.addInitScript(({ code, key, audioInputMode }) => {
    localStorage.setItem('global_class_ui_lang', code);
    const settings = {
      userApiKey: key || '', userGroqApiKey: '', savedApiKeys: [],
      driveBackupMode: 'manual', audioCacheEnabled: true, recordOriginalEnabled: true,
      audioInputMode, interviewTargets: ['ko', 'en'],
    };
    if (key) localStorage.setItem('global_class_settings', JSON.stringify(settings));

    const realFetch = window.fetch.bind(window);
    (window as any).__apiLog = [];
    const normalize = (headers: any) => {
      const out: Record<string, string> = {};
      if (!headers) return out;
      if (typeof headers.forEach === 'function' && !Array.isArray(headers)) {
        headers.forEach((value: any, name: any) => { out[String(name).toLowerCase()] = String(value); });
        return out;
      }
      for (const [name, value] of Object.entries(headers)) out[name.toLowerCase()] = String(value);
      return out;
    };
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
      status, headers: { 'Content-Type': 'application/json' },
    });
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const headers = normalize(init?.headers);
      const kind = url.includes('/api/') ? url.split('/api/')[1].split('?')[0] : url;
      (window as any).__apiLog.push({ kind, url, headers, method: init?.method || 'GET' });
      if (url.includes('/api/transcribe-accounts')) {
        return json({ accounts: (window as any).__accounts, defaultAccount: '1' });
      }
      if (url.includes('/api/transcribe-file')) return (window as any).__transcribeFile();
      if (url.includes('/api/live-token')) return (window as any).__liveToken();
      if (url.includes('/api/translate')) return (window as any).__translate();
      if (url.includes('/api/detect-language')) return json({ code: 'ko', confidence: 0.9 });
      if (url.includes('/api/interview-answer')) return json({ shouldAnswer: false, answer: '', language: 'ko' });
      if (url.includes('/api/session-metadata')) return json({ title: 'test', summary: 'test' });
      if (url.includes('/api/')) return json({ error: 'not part of this test' }, 404);
      return realFetch(input, init);
    };

    Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: undefined });
    Object.defineProperty(window, 'webkitSpeechRecognition', { configurable: true, value: undefined });
    // A real (silent) MediaStream, so the page's AudioContext can read it.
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
    class FakeMediaRecorder {
      static isTypeSupported() { return true; }
      state: RecordingState = 'inactive';
      mimeType = 'audio/webm';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;
      constructor(_stream: MediaStream, opts?: MediaRecorderOptions) {
        if (opts?.mimeType) this.mimeType = opts.mimeType;
      }
      start() { this.state = 'recording'; }
      stop() { this.state = 'inactive'; this.onstop?.(); }
    }
    Object.defineProperty(window, 'MediaRecorder', { configurable: true, value: FakeMediaRecorder });
  }, { code: lang, key: options.key || '', audioInputMode: options.audioInputMode || 'mic' });

  await page.addInitScript(({ accounts, translate, liveToken, transcribeFile }) => {
    (window as any).__accounts = accounts;
    const answer = (value: { status: number; body: unknown }) => new Response(
      JSON.stringify(value.body), { status: value.status, headers: { 'Content-Type': 'application/json' } },
    );
    (window as any).__translate = async () => answer(translate);
    (window as any).__liveToken = async () => answer(liveToken);
    (window as any).__transcribeFile = async () => answer(transcribeFile);
  }, {
    accounts: options.accounts ?? { '1': true, '2': false },
    translate: options.translate ?? { status: 200, body: { translated: 'Hello.' } },
    liveToken: options.liveToken ?? { status: 200, body: { 'token': 'ok' } },
    transcribeFile: options.transcribeFile ?? {
      status: 200,
      body: { text: '안녕하세요', words: [{ speaker: 'spk_1', text: '안녕하세요', start: 0, end: 1 }] },
    },
  });
}

async function apiLog(page: Page) {
  return page.evaluate(() => (window as any).__apiLog as Array<{
    kind: string; url: string; headers: Record<string, string>; method: string;
  }>);
}

async function startFileTranscription(page: Page) {
  await page.locator('[data-testid="transcribe-file-input"]').setInputFiles({
    name: 'sample.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from([0x49, 0x44, 0x33]),
  });
  await page.getByRole('button', { name: '받아쓰기 시작' }).click();
}

const noOverflow = async (page: Page, label: string, selector: string) => {
  const metrics = await page.evaluate((sel) => {
    const root = document.querySelector(sel) as HTMLElement | null;
    if (!root) return null;
    const box = root.getBoundingClientRect();
    const elements = [root, ...Array.from(root.querySelectorAll('div, p, span, button'))];
    return {
      inside: box.left >= -1 && box.right <= window.innerWidth + 1,
      clipped: elements.some((el) => (el as HTMLElement).clientWidth > 0 && (el as HTMLElement).scrollWidth > (el as HTMLElement).clientWidth + 1),
    };
  }, selector);
  expect(metrics, `${label} measure`).not.toBeNull();
  expect(metrics!.clipped, `${label} clipped`).toBe(false);
  expect(metrics!.inside, `${label} outside viewport`).toBe(true);
};

test.describe('받아쓰기 개인 키', () => {
  test('개인 키가 있으면 파일·실시간 받아쓰기 요청에 키 머리글을 보낸다', async ({ page }) => {
    await installApi(page, { key: GEMINI_KEY });
    await page.goto('/transcribe');
    await startFileTranscription(page);
    await expect.poll(async () => (await apiLog(page)).some((e) => e.kind === 'transcribe-file')).toBe(true);

    await page.getByRole('tab', { name: '실시간 받아쓰기' }).click();
    await page.getByRole('button', { name: '받아쓰기 시작' }).click();
    await expect.poll(async () => (await apiLog(page)).some((e) => e.kind === 'live-token')).toBe(true);

    const entries = await apiLog(page);
    const file = entries.find((e) => e.kind === 'transcribe-file')!;
    const live = entries.find((e) => e.kind === 'live-token')!;
    expect(file.headers['x-user-api-key']).toBe(GEMINI_KEY);
    // FormData sets its own boundary, so the client must not set the type itself.
    expect(file.headers['content-type']).toBeUndefined();
    expect(live.headers['x-user-api-key']).toBe(GEMINI_KEY);
    // No device counter is introduced for keyed requests.
    expect(file.headers['x-device-id']).toBeUndefined();
  });

  test('관리자는 개인 키를 보내지 않고 계정을 고른다', async ({ page }) => {
    await installApi(page, { key: GEMINI_KEY, admin: true, accounts: { '1': true, '2': true } });
    await page.goto('/transcribe');
    await expect(page.getByRole('group', { name: '받아쓰기 계정 선택' })).toBeVisible();
    await startFileTranscription(page);
    await expect.poll(async () => (await apiLog(page)).some((e) => e.kind === 'transcribe-file')).toBe(true);

    const entries = await apiLog(page);
    for (const entry of entries.filter((e) => e.kind === 'transcribe-file' || e.kind === 'live-token')) {
      expect(entry.headers['x-user-api-key'], entry.kind).toBeUndefined();
      expect(entry.headers['x-device-id'], entry.kind).toBeUndefined();
    }
  });

  test('키가 없으면 지금과 같은 요청을 보낸다', async ({ page }) => {
    await installApi(page, {});
    await page.goto('/transcribe');
    await startFileTranscription(page);
    await expect.poll(async () => (await apiLog(page)).some((e) => e.kind === 'transcribe-file')).toBe(true);

    await page.getByRole('tab', { name: '실시간 받아쓰기' }).click();
    await page.getByRole('button', { name: '받아쓰기 시작' }).click();
    await expect.poll(async () => (await apiLog(page)).some((e) => e.kind === 'live-token')).toBe(true);

    const entries = await apiLog(page);
    for (const entry of entries.filter((e) => e.kind === 'transcribe-file' || e.kind === 'live-token')) {
      expect(entry.headers['x-user-api-key'], entry.kind).toBeUndefined();
      expect(entry.headers['x-user-groq-key'], entry.kind).toBeUndefined();
      expect(entry.headers['x-device-id'], entry.kind).toBeUndefined();
      expect(entry.headers['x-trial-session'], entry.kind).toBeUndefined();
    }
  });

  test('서버 계정이 없어도 개인 키가 있으면 시작할 수 있고 안내가 사라진다', async ({ page }) => {
    await installApi(page, { accounts: { '1': false, '2': false } });
    await page.goto('/transcribe');
    const start = page.getByRole('button', { name: '받아쓰기 시작' });
    await expect(start).toBeDisabled();
    await expect(page.getByText('지금은 연결할 수 없습니다')).toBeVisible();

    await page.evaluate((key) => {
      localStorage.setItem('global_class_settings', JSON.stringify({
        userApiKey: key, userGroqApiKey: '', savedApiKeys: [],
        driveBackupMode: 'manual', audioCacheEnabled: true, recordOriginalEnabled: true,
        audioInputMode: 'mic', interviewTargets: ['ko', 'en'],
      }));
    }, GEMINI_KEY);
    await page.reload();
    await page.locator('[data-testid="transcribe-file-input"]').setInputFiles({
      name: 'sample.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from([0x49, 0x44, 0x33]),
    });
    await expect(page.getByRole('button', { name: '받아쓰기 시작' })).toBeEnabled();
    await expect(page.getByText('지금은 연결할 수 없습니다')).toHaveCount(0);
    await page.getByRole('button', { name: '받아쓰기 시작' }).click();
    await expect.poll(async () => (await apiLog(page)).some((e) => e.kind === 'transcribe-file')).toBe(true);
  });
});

test.describe('틀린 키 안내', () => {
  test('파일 받아쓰기: 거부된 키 자리에 새 문구가 보인다', async ({ page }) => {
    await installApi(page, {
      key: GEMINI_KEY,
      transcribeFile: { status: 401, body: { error: 'refused', code: 'user_key_rejected' } },
    });
    await page.goto('/transcribe');
    await startFileTranscription(page);
    await expect(page.getByRole('alert')).toHaveText(REJECTED_TEXT.ko);
    await expect(page.getByText('받아쓰기 요청이 거부되었습니다')).toHaveCount(0);
  });

  test('실시간 받아쓰기: 거부된 키 자리에 새 문구가 보인다', async ({ page }) => {
    await installApi(page, {
      key: GEMINI_KEY,
      liveToken: { status: 401, body: { error: 'no', code: 'user_key_rejected' } },
    });
    await page.goto('/transcribe');
    await page.getByRole('tab', { name: '실시간 받아쓰기' }).click();
    await page.getByRole('button', { name: '받아쓰기 시작' }).click();
    await expect(page.getByRole('alert')).toHaveText(REJECTED_TEXT.ko);
  });

  test('받아쓰기의 다른 401·403 은 지금 문구 그대로다', async ({ page }) => {
    await installApi(page, {
      key: GEMINI_KEY,
      transcribeFile: { status: 403, body: { error: 'denied' } },
    });
    await page.goto('/transcribe');
    await startFileTranscription(page);
    await expect(page.getByRole('alert')).toHaveText('받아쓰기 요청이 거부되었습니다. 관리자에게 사용 권한을 확인해 주세요.');
  });

  test('번역: 사용량 초과와 같은 알림으로 한 번만 보인다', async ({ page }) => {
    await installApi(page, {
      key: GEMINI_KEY,
      translate: { status: 401, body: { error: 'refused', code: 'user_key_rejected' } },
    });
    await page.goto('/?mode=interview');
    await expect(page.locator('header')).toBeVisible();
    const input = page.getByRole('textbox', { name: '인터뷰 텍스트 입력' });
    await input.fill('안녕하세요');
    await input.press('Enter');
    await expect(page.getByTestId('app-toast').filter({ hasText: REJECTED_TEXT.ko })).toBeVisible();
    await input.fill('두 번째 문장입니다');
    await input.press('Enter');
    await page.waitForTimeout(500);
    await expect(page.getByTestId('app-toast').filter({ hasText: REJECTED_TEXT.ko })).toHaveCount(1);
  });

  test('인터뷰 음성 인식: 키가 없다는 자리 대신 새 문구가 보인다', async ({ page }) => {
    await installApi(page, {
      key: GEMINI_KEY,
      audioInputMode: 'system',
      liveToken: { status: 401, body: { error: 'no', code: 'user_key_rejected' } },
    });
    await page.goto('/?mode=interview');
    await expect(page.locator('header')).toBeVisible();
    await page.getByTitle(/마이크 켜기/).click();
    await expect(page.getByText(REJECTED_TEXT.ko).first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('음성 인식에 필요한 키가 설정되지 않았습니다')).toHaveCount(0);
    const entries = await apiLog(page);
    expect(entries.some((e) => e.kind === 'live-token' && e.headers['x-user-api-key'] === GEMINI_KEY)).toBe(true);
  });

  test('통역 음성 인식: 키가 없다는 자리 대신 새 문구가 보인다', async ({ page }) => {
    await installApi(page, {
      key: GEMINI_KEY,
      audioInputMode: 'system',
      liveToken: { status: 401, body: { error: 'no', code: 'user_key_rejected' } },
    });
    await page.goto('/classroom');
    await expect(page.locator('header')).toBeVisible();
    await page.getByTitle(/마이크 켜기/).click();
    await expect(page.getByText(REJECTED_TEXT.ko).first()).toBeVisible({ timeout: 15000 });
  });
});

for (const lang of ['ko', 'en', 'ru', 'ar'] as const) {
  for (const width of [360, 1024]) {
    test(`${lang} ${width}: 받아쓰기의 키 안내가 넘치지 않는다`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await installApi(page, {
        lang,
        key: GEMINI_KEY,
        transcribeFile: { status: 401, body: { error: 'refused', code: 'user_key_rejected' } },
        translate: { status: 401, body: { error: 'refused', code: 'user_key_rejected' } },
      });
      await page.goto('/transcribe');
      await page.locator('[data-testid="transcribe-file-input"]').setInputFiles({
        name: 'sample.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from([0x49, 0x44, 0x33]),
      });
      await page.getByTestId('transcribe-file-panel').locator('button.bg-indigo-600').click();
      const alert = page.getByRole('alert');
      await expect(alert).toHaveText(REJECTED_TEXT[lang]);
      await noOverflow(page, `${lang} ${width} transcribe`, '[role="alert"]');
    });
  }
}

for (const lang of ['ko', 'en', 'ru', 'ar'] as const) {
  test(`${lang}: 번역 알림이 넘치지 않는다`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await installApi(page, {
      lang,
      key: GEMINI_KEY,
      translate: { status: 401, body: { error: 'refused', code: 'user_key_rejected' } },
    });
    await page.goto('/?mode=interview');
    await expect(page.locator('header')).toBeVisible();
    const input = page.getByRole('textbox', { name: INTERVIEW_INPUT[lang] });
    await input.fill('hello');
    await input.press('Enter');
    const toast = page.getByTestId('app-toast').filter({ hasText: REJECTED_TEXT[lang] });
    await expect(toast).toBeVisible();
    await noOverflow(page, `${lang} toast`, '[data-testid="app-toast"]');
  });
}
