import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test.beforeEach(async ({ page }) => {
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (!['localhost', '127.0.0.1'].includes(url.hostname)) return route.abort();
        if (url.pathname.endsWith('/auth/me')) return route.fulfill({ status: 401, json: { authenticated: false } });
        if (url.pathname.endsWith('/transcribe-accounts')) return route.fulfill({ json: { accounts: { '1': true, '2': false }, defaultAccount: '1' } });
        if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 404, json: {} });
        return route.continue();
    });
    await page.addInitScript(() => {
        const key = 'global_class_ui_lang';
        if (!localStorage.getItem(key)) localStorage.setItem(key, 'ar');
    });
});

test('아랍어 화면에서도 대화 원문과 번역 방향은 따로 정해진다', async ({ page }) => {
    await page.addInitScript(() => {
        const now = Date.now();
        const items = ['Good morning', 'صباح الخير'].map((original, i, texts) => ({
            id: `sample-${i}`, original, translated: texts[1 - i], timestamp: now + i, isTranslating: false,
        }));
        localStorage.setItem('global_classroom_sessions', JSON.stringify([
            { id: 'demo', title: 'درس', createdAt: now, updatedAt: now, items },
        ]));
    });
    await page.goto('/classroom');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    const check = async () => {
        for (const id of ['card-original', 'card-translated-text']) {
            const fields = page.getByTestId(id);
            await expect(fields).toHaveCount(2);
            await expect(fields.filter({ hasText: 'Good morning' })).toHaveCSS('direction', 'ltr');
            await expect(fields.filter({ hasText: 'صباح الخير' })).toHaveCSS('direction', 'rtl');
        }
    };
    await check();
    await page.getByTestId('card-more').first().click();
    await expect(page.getByTestId('card-menu')).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await page.locator('header select').first().selectOption('vi');
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    await check();
});

test('아랍어 설정에서도 모델 이름 속 버전 번호가 이름 왼쪽에 놓인다', async ({ page }) => {
    await page.goto('/?mode=interview');
    await page.getByRole('button', { name: 'إعدادات المقابلة', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const hint = dialog.locator('p').filter({ hasText: 'إذا لم يستجب النموذج المختار' });
    await expect(hint).toHaveCSS('direction', 'rtl');
    await dialog.locator('#translation-model').selectOption('gemini-3.5-flash-lite');
    const modelLabel = dialog.locator('#translation-model-details');
    await expect(modelLabel).toHaveText('Gemini 3.5 Flash Lite');
    for (const width of [390, 1024]) {
        await page.setViewportSize({ width, height: 844 });
        const order = await modelLabel.evaluate(async element => {
            await document.fonts.ready;
            const text = element.firstChild!;
            const bounds = (word: string) => {
                const start = text.textContent!.indexOf(word);
                const range = document.createRange();
                range.setStart(text, start);
                range.setEnd(text, start + word.length);
                return range.getBoundingClientRect();
            };
            const version = bounds('3.5');
            const name = bounds('Flash');
            return { versionRight: version.right, nameLeft: name.left, lineGap: Math.abs(version.top - name.top) };
        });
        // 기대값: 숫자와 영문 이름은 같은 줄에서 왼쪽부터 읽힌다.
        expect(order.lineGap).toBeLessThan(1);
        expect(order.versionRight).toBeLessThan(order.nameLeft);
    }
});

async function selectFile(page: Page) {
    await page.goto('/transcribe');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await page.getByTestId('transcribe-file-input').setInputFiles({
        name: 'class.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from([0x49, 0x44, 0x33]),
    });
    await page.getByRole('button', { name: 'بدء التفريغ الصوتي', exact: true }).click();
}

for (const [header, reason] of [
    ['x-trial-remaining', 'لقد استنفدت محاولاتك المجانية. تواصل مع المشرف للمتابعة.'],
    ['retry-after', 'هناك طلبات كثيرة جدًا. انتظر قليلًا ثم أعد المحاولة.'],
    ['', 'بلغت الحد الأقصى للتفريغ الصوتي. أعد المحاولة لاحقًا.'],
]) {
    test(`받아쓰기 한도와 오류 원문 분리: ${header || '429'}`, async ({ page }) => {
        await page.route('**/api/transcribe-file', route => route.fulfill({
            status: 429, headers: header ? { [header]: header === 'retry-after' ? '12' : '0' } : {},
            json: { error: 'private upstream error: 전사' },
        }));
        await selectFile(page);
        await expect(page.getByRole('alert')).toHaveText(reason);
        await expect(page.locator('body')).not.toContainText('private upstream');
        await page.locator('header select').first().selectOption('ja');
        await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
        await expect(page.getByRole('alert')).toHaveText(/[ぁ-ゟァ-ヿ]/);
        await page.reload();
        await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
    });
}

test('화면의 말한 사람 이름을 번역해도 두 파일의 형식과 원래 표기는 유지한다', async ({ page }) => {
    await page.route('**/api/transcribe-file', route => route.fulfill({ json: { text: 'مرحبا', words: [] } }));
    await selectFile(page);
    await expect(page.getByRole('textbox', { name: 'المتحدث 1' })).toHaveValue('متحدث غير معروف');
    for (const [label, name, content] of [
        ['نص مع التوقيت', 'transcript-timed.txt', '[--:-- - --:--] 말한 사람 모름: مرحبا'],
        ['نص حسب المتحدث', 'transcript-draft.md', '**말한 사람 모름:** مرحبا'],
    ]) {
        const next = page.waitForEvent('download');
        await page.getByRole('button', { name: label, exact: true }).click();
        const download = await next;
        expect(download.suggestedFilename()).toBe(name);
        expect(await readFile(await download.path(), 'utf8')).toBe(content);
    }
});
