import { expect, test, type Page } from '@playwright/test';

const local = '이 기기에 파일로 저장';
const destinations = ['Google Docs 저장', 'Google Drive 백업', 'Classroom 제출', 'NotebookLM용 소스 저장'];
const trigger = (page: Page) => page.locator('header').getByRole('button', { name: '내보내기', exact: true });
const member = { ref: '0123456789ab', name: '가상 회원', picture: '', email: '', emailVerified: false };

async function openPage(page: Page, session: 'guest' | 'member' | 'connected', path = '/classroom') {
    const attempts: string[] = [];
    page.on('download', () => attempts.push('download'));
    page.on('popup', () => attempts.push('popup'));
    await page.route('**/*', route => {
        const { hostname, pathname } = new URL(route.request().url());
        if (hostname.endsWith('.googleapis.com') && !hostname.startsWith('fonts.')) attempts.push(hostname);
        if (!['localhost', '127.0.0.1'].includes(hostname)) return route.abort();
        if (pathname === '/auth/me') return route.fulfill(session === 'guest'
            ? { status: 401, json: { authenticated: false } }
            : { json: { authenticated: true, user: member } });
        if (pathname === '/api/detect-language') return route.fulfill({ json: { code: 'ko' } });
        if (pathname === '/api/translate') return route.fulfill({ json: { translated: 'A short note.' } });
        if (pathname === '/api/session-metadata') return route.fulfill({ json: { title: '메모', summary: '수업' } });
        // The member gate is off: the server has no such route.
        if (pathname === '/api/membership') return route.fulfill({ status: 404, json: { error: 'not_found' } });
        if (pathname.startsWith('/auth/') || pathname.startsWith('/api/')) {
            attempts.push(pathname);
            return route.abort();
        }
        return route.continue();
    });
    if (session === 'connected') {
        await page.addInitScript(ref => {
            sessionStorage.setItem('google_access_token', 'e2e-connector');
            sessionStorage.setItem('google_access_token_owner', ref);
        }, member.ref);
    }
    await page.goto(path);
    await expect(page.getByTestId(session === 'guest' ? 'login' : 'profile-toggle')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    return attempts;
}

for (const path of ['/classroom', '/interview']) {
    test(`${path}에서 내보내기 단추 바로 아래에 열리고 작은 화면에서도 마지막 항목에 닿는다`, async ({ page }) => {
        await page.setViewportSize({ width: 360, height: 800 });
        await openPage(page, 'guest', path);
        const button = trigger(page);
        // The same item also locates the old, detached panel before it had a test id.
        const menu = page.getByRole('button', { name: 'Google Docs 저장', exact: true }).locator('..');
        await button.click();
        await expect(menu).toBeVisible();
        for (const [width, height] of [[360, 800], [390, 844], [1024, 768], [360, 320]]) {
            await page.setViewportSize({ width, height });
            await expect.poll(() => menu.evaluate(panel => {
                const anchor = document.querySelector('header button[aria-label="내보내기"]')!.getBoundingClientRect();
                const box = panel.getBoundingClientRect();
                const center = anchor.left + anchor.width / 2;
                return {
                    below: box.top >= anchor.bottom && box.top - anchor.bottom <= 8,
                    aligned: box.left <= center && center <= box.right,
                    inside: box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight && box.height > 0,
                    fits: panel.scrollWidth <= panel.clientWidth,
                };
            })).toEqual({ below: true, aligned: true, inside: true, fits: true });
        }
        await expect(menu).toHaveAttribute('data-testid', 'export-menu');
        expect(await menu.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
        await page.keyboard.press('End');
        const last = menu.getByRole('button', { name: destinations[3], exact: true });
        await expect(last).toBeFocused();
        await expect(last).toBeInViewport({ ratio: 1 });
        expect(await last.evaluate(el => {
            const r = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        })).toBe(true);
    });
}

test('키보드로 항목을 고르고 닫으면 초점이 돌아오며, 바깥을 눌러도 닫힌다', async ({ page }) => {
    await openPage(page, 'guest');
    const button = trigger(page);
    const menu = page.getByTestId('export-menu');
    await button.press('Enter');
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    const items = menu.getByRole('button');
    await expect(items.first()).toHaveAccessibleName(local);
    await expect(items.first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(items.nth(1)).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(items.first()).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(items.nth(1)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(button).toBeFocused();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await button.press('ArrowUp');
    await expect(items.last()).toBeFocused();
    await page.keyboard.press('Home');
    await expect(items.first()).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(menu).toBeHidden();
    await expect(button).toBeFocused();
    await button.press('Space');
    await expect(menu).toBeVisible();
    await page.locator('header h1').click();
    await expect(menu).toBeHidden();
    await button.click();
    await expect(menu).toBeVisible();
    await button.click();
    await expect(menu).toBeHidden();
});

for (const session of ['guest', 'member'] as const) {
    const hint = session === 'guest' ? '로그인이 필요합니다' : 'Google 연결이 필요합니다';
    const action = session === 'guest' ? '로그인' : 'Google 연결';
    test(`네 곳 모두 '${hint}' 안내 후 직접 선택할 때까지 아무 작업도 하지 않는다`, async ({ page }) => {
        const attempts = await openPage(page, session);
        await page.getByTestId('text-input-toggle').click();
        const input = page.locator('#translation-input');
        await input.fill('짧은 메모입니다.');
        await input.press('Enter');
        await expect(page.getByText('A short note.', { exact: true })).toBeVisible();
        const menu = page.getByTestId('export-menu');
        for (const name of destinations) {
            await trigger(page).click();
            await expect(menu.getByRole('button')).toHaveCount(5);
            await expect(menu.getByRole('button').first()).toHaveText(local);
            const option = menu.getByRole('button', { name, exact: true });
            await expect(option.getByText(hint, { exact: true })).toBeVisible();
            await expect(option).toHaveAccessibleDescription(hint);
            await option.click();
            await expect(menu.getByText(hint, { exact: true })).toBeVisible();
            await expect(menu.getByRole('button', { name: action, exact: true })).toBeFocused();
            await expect(page.getByRole('dialog')).toHaveCount(0);
            await expect(page).toHaveURL(/\/classroom$/);
            await page.keyboard.press('Escape');
            await expect(menu).toBeHidden();
            await expect(trigger(page)).toBeFocused();
            expect(attempts).toEqual([]);
        }
    });
}

for (const session of ['guest', 'connected'] as const) {
    test(`빈 대화는 ${session === 'guest' ? '로그인 전에도' : '연결 후에도'} 안내만 하고 내보내지 않는다`, async ({ page }) => {
        const attempts = await openPage(page, session);
        const menu = page.getByTestId('export-menu');
        const requests: string[] = [];
        page.on('request', request => {
            if (['fetch', 'xhr', 'document'].includes(request.resourceType())) requests.push(new URL(request.url()).pathname);
        });
        for (const name of [...destinations, local]) {
            await trigger(page).click();
            if (session === 'connected') await expect(menu).not.toContainText('필요합니다');
            await page.getByRole('button', { name, exact: true }).click();
            await expect(menu).toBeHidden();
            const notice = page.getByTestId('app-toast');
            await expect(notice).toContainText('저장할 내용이 없습니다');
            await expect(page.getByRole('dialog')).toHaveCount(0);
            await notice.getByRole('button', { name: '닫기' }).click();
            await expect(notice).toHaveCount(0);
            expect(attempts).toEqual([]);
            expect(requests).toEqual([]);
        }
    });
}
