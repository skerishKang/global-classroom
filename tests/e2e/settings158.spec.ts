import { expect, test, type Locator, type Page } from '@playwright/test';

const locales = [
    ['ko', '인터뷰 설정', '저장된 음성', '설정 닫기', '대화 기록', '전체 삭제'],
    ['en', 'Interview settings', 'Saved audio', 'Close settings', 'Conversation history', 'Delete all'],
    ['ja', 'インタビュー設定', '保存した音声', '設定を閉じる', '会話履歴', 'すべて削除'],
    ['zh', '访谈设置', '已保存的语音', '关闭设置', '对话记录', '全部删除'],
    ['vi', 'Cài đặt phỏng vấn', 'Âm thanh đã lưu', 'Đóng cài đặt', 'Lịch sử trò chuyện', 'Xóa tất cả'],
    ['es', 'Ajustes de entrevista', 'Audio guardado', 'Cerrar configuración', 'Historial de conversaciones', 'Eliminar todo'],
    ['fr', 'Paramètres de l’entretien', 'Audio enregistré', 'Fermer les paramètres', 'Historique des conversations', 'Tout supprimer'],
    ['de', 'Intervieweinstellungen', 'Gespeicherte Audiodaten', 'Einstellungen schließen', 'Gesprächsverlauf', 'Alle löschen'],
    ['ru', 'Настройки интервью', 'Сохранённые аудиозаписи', 'Закрыть настройки', 'История разговоров', 'Удалить всё'],
];

async function open(page: Page, lang: string, admin = false) {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (!['localhost', '127.0.0.1'].includes(url.hostname)) return route.abort();
        if (url.pathname.endsWith('/auth/me')) {
            const user = { ref: '0123456789ab', name: 'Sample', picture: '', accountId: `sub_${'a'.repeat(80)}` };
            return route.fulfill(admin
                ? { status: 200, json: { authenticated: true, user, isAdmin: true } }
                : { status: 401, json: { authenticated: false } });
        }
        if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 404, json: {} });
        return route.continue();
    });
    await page.addInitScript(code => localStorage.setItem('global_class_ui_lang', code), lang);
    await page.goto('/?mode=interview');
    await expect(page.locator('header')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
}

async function checkDialog(dialog: Locator, lang: string) {
    const result = await dialog.evaluate(root => {
        const controls = Array.from(root.querySelectorAll<HTMLElement>('button, a, select'));
        const labels = Array.from(root.querySelectorAll('[aria-label], [placeholder], [title]'))
            .flatMap(el => ['aria-label', 'placeholder', 'title'].map(name => el.getAttribute(name)));
        const elements = [root, ...Array.from(root.querySelectorAll('div, p, label, span, button, a, code'))];
        return {
            korean: /[가-힣]/.test(root.textContent + labels.join(' ')),
            tooSmall: controls.some(el => el.offsetWidth < 44 || el.offsetHeight < 44),
            unnamed: controls.some(el => !el.textContent?.trim() && !el.getAttribute('aria-label')),
            overflow: elements.some(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1),
            tinyText: elements.some(el => parseFloat(getComputedStyle(el).fontSize) < 12),
        };
    });
    expect(result).toEqual({ korean: lang === 'ko', tooSmall: false, unnamed: false, overflow: false, tinyText: false });
}

for (const [lang, openSettings, audio, closeSettings, history, clear] of locales) {
    test(`${lang}: 좁은 화면에서 설정과 기록을 화면 언어로 읽고 닫을 수 있다`, async ({ page }) => {
        await open(page, lang);
        const header = page.locator('header');
        await header.getByRole('button', { name: openSettings, exact: true }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog.getByText(audio, { exact: true })).toBeVisible();
        await checkDialog(dialog, lang);
        if (lang === 'ko') {
            await expect(dialog.getByText('이 브라우저에 저장한 키', { exact: true })).toBeVisible();
            await expect(dialog.getByText('반에서 함께 쓰는 키', { exact: true })).toBeVisible();
            await expect(dialog).toContainText('개인 키를 넣으면 AI 기능을 이 키로 사용하며, 공용 키는 쓰지 않습니다.');
            await expect(dialog).toContainText('키는 이 브라우저에만 저장됩니다.');
            await expect(dialog.locator('option')).toHaveText([
                '자동 (추천)', 'GPT-OSS 20B', 'GPT-OSS 120B', 'Qwen3.8 27B', 'Gemini 3.5 Flash Lite', 'Gemini 3.1 Flash Lite',
            ]);
            await expect(dialog).toContainText('고른 모델이 응답하지 않으면 다른 모델로 자동 번역합니다.');
        }
        if (lang === 'en') {
            const model = dialog.getByRole('combobox', { name: 'AI translation model' });
            await expect(model.locator('option')).toHaveText([
                'Auto (recommended)', 'GPT-OSS 20B', 'GPT-OSS 120B', 'Qwen3.8 27B', 'Gemini 3.5 Flash Lite', 'Gemini 3.1 Flash Lite',
            ]);
            for (const index of [0, 1, 2, 3, 4, 5]) {
                await model.selectOption({ index });
                const selected = await model.locator('option:checked').innerText();
                await expect(dialog.locator('#translation-model-details')).toHaveText(selected);
            }
            await expect(dialog).toContainText('If the selected model does not respond, another model translates automatically.');
            await expect(dialog).toContainText('Keys saved in this browser');
            await expect(dialog).toContainText('Key shared by your class');
            await expect(dialog).toContainText('AI features use that key and never the shared key');
        }
        await dialog.getByRole('button', { name: closeSettings, exact: true }).click();
        await expect(dialog).toHaveCount(0);
        await header.getByRole('button', { name: history, exact: true }).click();
        await expect(dialog).toHaveAccessibleName(history);
        await expect(dialog.getByTestId('history-clear-all')).toHaveAccessibleName(clear);
        await checkDialog(dialog, lang);
        await dialog.getByRole('button').first().click();
        await expect(dialog).toHaveCount(0);
    });
}

test('긴 계정 번호와 관리자 진단 제목이 휴대폰 폭에 맞는다', async ({ page }) => {
    await open(page, 'ko', true);
    const profile = page.getByTestId('profile-toggle');
    const menu = page.getByTestId('profile-menu');
    await profile.click();
    await menu.getByRole('button', { name: '설정', exact: true }).click();
    await expect(page.getByTestId('account-number-row')).toContainText(`sub_${'a'.repeat(80)}`);
    await checkDialog(page.getByRole('dialog'), 'ko');
    await page.getByRole('button', { name: '설정 닫기' }).click();
    await profile.click();
    await menu.getByRole('button', { name: '관리자 모드' }).click();
    const admin = page.getByRole('dialog', { name: '관리자 모드' });
    await expect(admin.getByText('서버 API 테스트', { exact: true })).toBeVisible();
    await checkDialog(admin, 'ko');
});