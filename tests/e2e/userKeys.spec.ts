import { expect, test, type Page } from '@playwright/test';

const GEMINI_KEY = 'AIzaFakePersonalGeminiKey0001';
const GROQ_KEY = 'gsk_fake_personal_groq_key_0001';

const COPY = {
    ko: {
        settings: '인터뷰 설정',
        close: '설정 닫기',
        label: '개인 Groq API 키 (선택)',
        getKey: 'Groq 키 발급받기',
        placeholder: 'Groq Console에서 받은 키',
        hint: '넣으면 번역이 더 빨라집니다. Gemini 키와 함께 쓸 때만 사용하며, 이 브라우저에만 저장됩니다.',
    },
    en: {
        settings: 'Interview settings',
        close: 'Close settings',
        label: 'Personal Groq API key (optional)',
        getKey: 'Get a Groq key',
        placeholder: 'Key from Groq Console',
        hint: 'Adding it makes translation faster. It is used only together with a Gemini key and is saved only in this browser.',
    },
    ru: {
        settings: 'Настройки интервью',
        close: 'Закрыть настройки',
        label: 'Личный ключ API Groq (необязательно)',
        getKey: 'Получить ключ Groq',
        placeholder: 'Ключ из Groq Console',
        hint: 'С ним перевод будет быстрее. Он используется только вместе с ключом Gemini и сохраняется только в этом браузере.',
    },
    ar: {
        settings: 'إعدادات المقابلة',
        close: 'إغلاق الإعدادات',
        label: 'مفتاح API Groq الشخصي (اختياري)',
        getKey: 'الحصول على مفتاح Groq',
        placeholder: 'مفتاح من Groq Console',
        hint: 'إضافته تجعل الترجمة أسرع. يُستخدم فقط مع مفتاح Gemini ويُحفظ في هذا المتصفح فقط.',
    },
} as const;

type Lang = keyof typeof COPY;

async function installCapture(page: Page, lang: Lang = 'ko') {
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
    await page.route('**/auth/me', (route) => route.fulfill({ status: 401, json: { authenticated: false } }));
    await page.route('**/auth/logout', (route) => route.fulfill({ status: 200, json: { ok: true } }));
    await page.route('**/api/**', (route) => route.fulfill({ status: 404, json: {} }));
    await page.addInitScript((code) => {
        localStorage.setItem('global_class_ui_lang', code);

        const realFetch = window.fetch.bind(window);
        (window as any).__apiLog = [];
        const normalizeHeaders = (headers: any) => {
            const out: Record<string, string> = {};
            if (!headers) return out;
            if (typeof headers.forEach === 'function' && !Array.isArray(headers)) {
                headers.forEach((value: any, key: any) => { out[String(key).toLowerCase()] = String(value); });
                return out;
            }
            if (Array.isArray(headers)) {
                for (const [key, value] of headers) out[String(key).toLowerCase()] = String(value);
                return out;
            }
            for (const [key, value] of Object.entries(headers)) out[String(key).toLowerCase()] = String(value);
            return out;
        };
        const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
            status,
            headers: { 'Content-Type': 'application/json' },
        });
        window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
            const headers = normalizeHeaders(init?.headers);
            const record = (kind: string) => (window as any).__apiLog.push({ kind, url, headers });
            if (url.includes('/api/live-token')) {
                record('live-token');
                return json({ error: 'test live unavailable' }, 500);
            }
            if (url.includes('/api/transcribe')) {
                record('transcribe');
                return json({ text: '안녕하세요.' });
            }
            if (url.includes('/api/translate')) {
                record('translate');
                return json({ translated: 'Hello.' });
            }
            if (url.includes('/api/detect-language')) return json({ code: 'ko', confidence: 0.9 });
            if (url.includes('/api/interview-answer')) return json({ shouldAnswer: false, answer: '', language: 'ko' });
            if (url.includes('/api/session-metadata')) return json({ title: 'test', summary: 'test' });
            return realFetch(input, init);
        };

        Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: undefined });
        Object.defineProperty(window, 'webkitSpeechRecognition', { configurable: true, value: undefined });
        const fakeTrack = { stop: () => { } } as unknown as MediaStreamTrack;
        const fakeStream = { getTracks: () => [fakeTrack] } as unknown as MediaStream;
        Object.defineProperty(navigator, 'mediaDevices', {
            configurable: true,
            value: { getUserMedia: async () => fakeStream, enumerateDevices: async () => [] },
        });
        let recorderStarts = 0;
        class FakeMediaRecorder {
            static isTypeSupported() { return true; }
            state: RecordingState = 'inactive';
            mimeType = 'audio/webm';
            ondataavailable: ((event: BlobEvent) => void) | null = null;
            onstop: (() => void) | null = null;
            constructor(_stream: MediaStream, options?: MediaRecorderOptions) {
                if (options?.mimeType) this.mimeType = options.mimeType;
            }
            start() {
                this.state = 'recording';
                recorderStarts += 1;
                if (recorderStarts === 1) {
                    window.setTimeout(() => { if (this.state === 'recording') this.stop(); }, 300);
                }
            }
            stop() {
                this.state = 'inactive';
                const blob = new Blob(['fake-audio'], { type: this.mimeType });
                this.ondataavailable?.({ data: blob } as BlobEvent);
                this.onstop?.();
            }
        }
        Object.defineProperty(window, 'MediaRecorder', { configurable: true, value: FakeMediaRecorder });
    }, lang);
}

async function openSettings(page: Page, lang: Lang) {
    await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('header')).toBeVisible();
    await page.getByRole('button', { name: COPY[lang].settings, exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    return dialog;
}

async function saveKeys(page: Page, dialog: any, keys: { gemini?: string; groq?: string }, lang: Lang) {
    if (keys.gemini !== undefined) await dialog.locator('#user-api-key').fill(keys.gemini);
    if (keys.groq !== undefined) await dialog.locator('#user-groq-api-key').fill(keys.groq);
    await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem('global_class_settings') || '{}')))
        .toMatchObject({
            ...(keys.gemini !== undefined ? { userApiKey: keys.gemini } : {}),
            ...(keys.groq !== undefined ? { userGroqApiKey: keys.groq } : {}),
        });
    await dialog.getByRole('button', { name: COPY[lang].close, exact: true }).click();
    await expect(dialog).toHaveCount(0);
}

async function apiLog(page: Page) {
    return page.evaluate(() => (window as any).__apiLog as Array<{ kind: string; url: string; headers: Record<string, string> }>);
}

async function triggerTranslate(page: Page) {
    const input = page.getByRole('textbox', { name: '인터뷰 텍스트 입력' });
    await input.fill('안녕하세요');
    await input.press('Enter');
    await expect.poll(async () => (await apiLog(page)).some((entry) => entry.kind === 'translate')).toBe(true);
}

async function triggerInterviewVoice(page: Page) {
    await page.getByTitle(/마이크 켜기/).click();
    await expect.poll(async () => {
        const entries = await apiLog(page);
        return entries.some((entry) => entry.kind === 'live-token')
            && entries.some((entry) => entry.kind === 'transcribe');
    }, { timeout: 15000 }).toBe(true);
}

test('설정에서 두 키를 넣으면 번역·인터뷰 토큰·인터뷰 받아쓰기 요청에 함께 실린다', async ({ page }) => {
    await installCapture(page, 'ko');
    const dialog = await openSettings(page, 'ko');

    const geminiInput = dialog.locator('#user-api-key');
    const groqInput = dialog.locator('#user-groq-api-key');
    await expect(groqInput).toHaveAttribute('type', 'password');
    await expect(dialog.getByText(COPY.ko.label, { exact: true })).toBeVisible();
    const link = dialog.getByRole('link', { name: COPY.ko.getKey, exact: true });
    await expect(link).toHaveAttribute('href', 'https://console.groq.com/keys');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noreferrer');
    await expect(dialog.getByText(COPY.ko.hint, { exact: true })).toBeVisible();
    await expect(geminiInput).toBeVisible();

    await saveKeys(page, dialog, { gemini: GEMINI_KEY, groq: GROQ_KEY }, 'ko');
    await triggerTranslate(page);
    await triggerInterviewVoice(page);

    const entries = await apiLog(page);
    for (const kind of ['translate', 'live-token', 'transcribe']) {
        const matching = entries.filter((entry) => entry.kind === kind);
        expect(matching.length, kind).toBeGreaterThan(0);
        for (const entry of matching) {
            expect(entry.headers['x-user-api-key'], kind).toBe(GEMINI_KEY);
            expect(entry.headers['x-user-groq-key'], kind).toBe(GROQ_KEY);
            expect(entry.url).toContain('/api/');
            expect(JSON.stringify(entry.headers)).not.toContain('device-id-extra');
        }
    }
});

test('Groq 키만 넣으면 어떤 요청에도 Groq 키를 보내지 않는다', async ({ page }) => {
    await installCapture(page, 'ko');
    const dialog = await openSettings(page, 'ko');
    await saveKeys(page, dialog, { groq: GROQ_KEY }, 'ko');
    await triggerTranslate(page);
    await triggerInterviewVoice(page);

    const entries = await apiLog(page);
    for (const kind of ['translate', 'live-token', 'transcribe']) {
        const matching = entries.filter((entry) => entry.kind === kind);
        expect(matching.length, kind).toBeGreaterThan(0);
        for (const entry of matching) {
            expect(entry.headers['x-user-groq-key'], kind).toBeUndefined();
            expect(entry.headers['x-user-api-key'], kind).toBeUndefined();
            expect(entry.headers['x-device-id'], kind).toBeTruthy();
            expect(entry.headers['x-trial-session'], kind).toBeTruthy();
        }
    }
});

for (const lang of ['ko', 'en', 'ru', 'ar'] as const) {
    test(`${lang}: Groq 키 칸이 폭 360과 1024에서 번역된 안내와 함께 보이고 넘치지 않는다`, async ({ page }) => {
        const copy = COPY[lang];
        await page.setViewportSize({ width: 360, height: 800 });
        await installCapture(page, lang);
        const dialog = await openSettings(page, lang);

        for (const width of [360, 1024]) {
            await page.setViewportSize({ width, height: 800 });
            const input = dialog.locator('#user-groq-api-key');
            await input.scrollIntoViewIfNeeded();
            await expect(input).toBeVisible();
            await expect(input).toHaveAttribute('type', 'password');
            await expect(input).toHaveAttribute('placeholder', copy.placeholder);
            await expect(dialog.getByText(copy.label, { exact: true })).toBeVisible();
            await expect(dialog.getByText(copy.hint, { exact: true })).toBeVisible();
            const link = dialog.getByRole('link', { name: copy.getKey, exact: true });
            await expect(link).toHaveAttribute('href', 'https://console.groq.com/keys');
            await expect(link).toHaveAttribute('target', '_blank');
            await expect(link).toHaveAttribute('rel', 'noreferrer');
            if (lang !== 'ko') {
                await expect(dialog.locator('#user-groq-api-key').locator('xpath=ancestor::div[contains(@class,"space-y-2")][1]'))
                    .not.toContainText(/[가-힣]/);
            }
            const metrics = await dialog.evaluate((root) => {
                const elements = [root, ...Array.from(root.querySelectorAll('div, p, label, span, button, a, input'))];
                const clipped = elements.some((el) => (el as HTMLElement).clientWidth > 0 && el.scrollWidth > el.clientWidth + 1);
                const input = root.querySelector('#user-groq-api-key') as HTMLElement;
                const box = input.getBoundingClientRect();
                const dialogBox = root.getBoundingClientRect();
                return {
                    clipped,
                    inputInside: box.left >= dialogBox.left - 1 && box.right <= dialogBox.right + 1,
                    inputHeight: box.height,
                };
            });
            expect(metrics.clipped, `${lang} ${width} clipped`).toBe(false);
            expect(metrics.inputInside, `${lang} ${width} input inside dialog`).toBe(true);
            expect(metrics.inputHeight, `${lang} ${width} input height`).toBeGreaterThanOrEqual(44);
        }
    });
}
