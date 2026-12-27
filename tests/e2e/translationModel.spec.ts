import { expect, test, type Page } from '@playwright/test';

const MODEL_NAMES = [
    '자동 (추천)', 'GPT-OSS 20B', 'GPT-OSS 120B', 'Qwen3.8 27B', 'Gemini 3.5 Flash Lite', 'Gemini 3.1 Flash Lite',
];

async function stubExternal(page: Page) {
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
    await page.route('**/auth/me', (route) => route.fulfill({ status: 401, json: { authenticated: false } }));
    await page.route('**/auth/logout', (route) => route.fulfill({ status: 200, json: { ok: true } }));
    await page.route('**/live-token', (route) => route.fulfill({ status: 200, json: { token: 'stub-token' } }));
    await page.route('**/api/**', (route) => route.fulfill({ status: 404, json: {} }));
}

async function openSettings(page: Page) {
    await page.getByRole('button', { name: '인터뷰 설정', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    return dialog;
}

test('고른 모델이 번역 요청에 실리고 새로고침 뒤에도 유지된다', async ({ page }) => {
    await page.addInitScript(() => {
        if (!localStorage.getItem('__seeded_model_choice')) {
            localStorage.clear();
            localStorage.setItem('__seeded_model_choice', '1');
            localStorage.setItem('global_class_ui_lang', 'ko');
            localStorage.setItem('global_class_settings', JSON.stringify({
                driveBackupMode: 'manual', audioCacheEnabled: true,
                recordOriginalEnabled: true, interviewTargets: ['ko', 'en'],
            }));
        }
        const log = { translations: [] as any[] };
        (window as any).__modelLog = log;
        const realFetch = window.fetch.bind(window);
        window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
            const json = (data: unknown) => new Response(JSON.stringify(data), {
                status: 200, headers: { 'Content-Type': 'application/json' },
            });
            if (url.includes('/api/detect-language')) return json({ code: 'ko', confidence: 0.9 });
            if (url.includes('/api/translate')) {
                const body = JSON.parse(String(init?.body || '{}'));
                log.translations.push(body);
                return json({ translated: 'KO:' + body.text });
            }
            if (url.includes('/api/interview-answer')) return json({ shouldAnswer: false, answer: '', language: 'en' });
            return realFetch(input, init);
        };
    });
    await stubExternal(page);

    await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
    const dialog = await openSettings(page);
    await expect(dialog.locator('option')).toHaveText(MODEL_NAMES);
    const select = dialog.locator('#translation-model');
    await select.selectOption('openai/gpt-oss-120b');
    await expect(dialog.locator('#translation-model-details')).toHaveText('GPT-OSS 120B');
    await expect.poll(async () => page.evaluate(() =>
        JSON.parse(localStorage.getItem('global_class_settings') || '{}').translationModel
    )).toBe('openai/gpt-oss-120b');
    await dialog.getByRole('button', { name: '설정 닫기', exact: true }).click();

    const input = page.getByRole('textbox', { name: '인터뷰 텍스트 입력' });
    await input.fill('Which model is sent?');
    await input.press('Enter');
    await expect.poll(async () => page.evaluate(() =>
        (window as any).__modelLog.translations
            .filter((body: any) => String(body.text).includes('Which model is sent?')).length
    )).toBe(1);
    expect(await page.evaluate(() =>
        (window as any).__modelLog.translations
            .filter((body: any) => String(body.text).includes('Which model is sent?'))
            .map((body: any) => body.model)
    )).toEqual(['openai/gpt-oss-120b']);

    await page.reload({ waitUntil: 'domcontentloaded' });
    const reopened = await openSettings(page);
    await expect(reopened.locator('#translation-model')).toHaveValue('openai/gpt-oss-120b');
    await expect(reopened.locator('#translation-model-details')).toHaveText('GPT-OSS 120B');
    await reopened.getByRole('button', { name: '설정 닫기', exact: true }).click();

    const inputAfterReload = page.getByRole('textbox', { name: '인터뷰 텍스트 입력' });
    await inputAfterReload.fill('Still the chosen model?');
    await inputAfterReload.press('Enter');
    await expect.poll(async () => page.evaluate(() =>
        (window as any).__modelLog.translations
            .filter((body: any) => String(body.text).includes('Still the chosen model?')).length
    )).toBe(1);
    expect(await page.evaluate(() =>
        (window as any).__modelLog.translations
            .filter((body: any) => String(body.text).includes('Still the chosen model?'))
            .map((body: any) => body.model)
    )).toEqual(['openai/gpt-oss-120b']);
});

test('옛 저장값은 자동으로 바뀌고 다른 설정과 저장된 키는 남는다', async ({ page }) => {
    await page.addInitScript(() => {
        localStorage.setItem('global_class_ui_lang', 'ko');
        localStorage.setItem('global_class_settings', JSON.stringify({
            translationModel: 'gemini-2.5-flash',
            driveBackupMode: 'auto',
            audioCacheEnabled: false,
            recordOriginalEnabled: false,
            audioInputMode: 'system',
            userApiKey: 'local-key-for-test',
            savedApiKeys: ['slot-a', 'slot-b'],
            interviewTargets: ['ko', 'en'],
        }));
    });
    await stubExternal(page);

    await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
    await expect.poll(async () => page.evaluate(() =>
        JSON.parse(localStorage.getItem('global_class_settings') || '{}').translationModel
    )).toBe('auto');

    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('global_class_settings') || '{}'))).toMatchObject({
        translationModel: 'auto',
        driveBackupMode: 'auto',
        audioCacheEnabled: false,
        recordOriginalEnabled: false,
        audioInputMode: 'system',
        userApiKey: 'local-key-for-test',
        savedApiKeys: ['slot-a', 'slot-b'],
        interviewTargets: ['ko', 'en'],
    });

    const dialog = await openSettings(page);
    await expect(dialog.locator('#translation-model')).toHaveValue('auto');
    await expect(dialog.locator('#translation-model-details')).toHaveText('자동 (추천)');
});
