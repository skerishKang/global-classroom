import { test, expect, type Page } from '@playwright/test';

async function prepare(page: Page) {
    const native: string[] = [];
    page.on('dialog', async dialog => {
        native.push(dialog.type());
        await dialog.dismiss();
    });
    await page.route('**/auth/me', route => route.fulfill({ status: 401, json: { authenticated: false } }));
    await page.addInitScript(() => {
        localStorage.setItem('global_class_ui_lang', 'ko');
        const items = [{ id: 'a', original: 'First sentence.', translated: '첫 문장', timestamp: 123 }];
        const sessions = ['lesson', 'practice'].map((title, index) => ({
            title, id: `s${index}`, items, createdAt: 123, updatedAt: 124, summary: '복습',
        }));
        localStorage.setItem('global_classroom_sessions', JSON.stringify(sessions));
    });
    await page.goto('/interview');
    await expect(page.getByTestId('transcript-cell')).toContainText('First sentence.');
    return native;
}

function audioCount(page: Page, seed = false) {
    return page.evaluate(insert => new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('global_classroom_audio_cache', 3);
        open.onupgradeneeded = () => {
            const store = open.result.createObjectStore('audio', { keyPath: 'id' });
            store.createIndex('updatedAt', 'updatedAt');
        };
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const tx = open.result.transaction('audio', insert ? 'readwrite' : 'readonly');
            const store = tx.objectStore('audio');
            if (insert) store.put({ id: 'a', updatedAt: 123, audioBase64: 'AA==' });
            const count = store.count();
            tx.onabort = () => reject(tx.error);
            tx.oncomplete = () => {
                open.result.close();
                resolve(count.result);
            };
        };
    }), seed);
}

const saved = (page: Page) => page.evaluate(() => localStorage.getItem('global_classroom_sessions'));

test('새 대화: 취소에 초점을 두고 Esc와 취소는 원래 대화와 초점을 유지한다', async ({ page }) => {
    const native = await prepare(page);
    const trigger = page.getByTestId('new-conversation');
    const dialog = page.getByRole('alertdialog', { name: '새 대화' });
    const cancel = dialog.getByRole('button', { name: '취소' });
    for (const action of ['Escape', 'cancel']) {
        await trigger.focus();
        await page.keyboard.press('Enter');
        await expect(dialog).toContainText('현재 대화를 저장하고 새로운 대화를 시작하시겠습니까?');
        await expect(cancel).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(dialog.getByRole('button', { name: '새 대화' })).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(cancel).toBeFocused();
        if (action === 'Escape') await page.keyboard.press('Escape');
        else await cancel.click();
        await expect(dialog).toHaveCount(0);
        await expect(trigger).toBeFocused();
        await expect(page.getByTestId('transcript-cell')).toContainText('First sentence.');
        expect(JSON.parse((await saved(page))!).length).toBe(2);
    }
    expect(native).toEqual([]);
});

test('전체 삭제: 확인 전에는 대화와 저장된 음성을 보존하고 승인 후에만 모두 지운다', async ({ page }) => {
    const native = await prepare(page);
    expect(await audioCount(page, true)).toBe(1);
    await page.getByRole('button', { name: '대화 기록', exact: true }).click();
    const trigger = page.getByTestId('history-clear-all');
    const dialog = page.getByRole('alertdialog', { name: '전체 삭제' });
    const cancel = dialog.getByRole('button', { name: '취소' });
    for (const action of ['Escape', 'cancel', 'delete']) {
        await trigger.click();
        await expect(dialog).toContainText('이 브라우저의 모든 대화와 저장된 음성이 지워집니다.');
        await expect(cancel).toBeFocused();
        if (action === 'delete') break;
        if (action === 'Escape') await page.keyboard.press('Escape');
        else await cancel.click();
        await expect(dialog).toHaveCount(0);
        await expect(trigger).toBeFocused();
        expect(await audioCount(page)).toBe(1);
        expect(await saved(page)).toContain('lesson');
        expect(await saved(page)).toContain('practice');
    }
    await dialog.getByRole('button', { name: '전체 삭제' }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => audioCount(page)).toBe(0);
    await expect.poll(() => saved(page)).not.toContain('First sentence.');
    expect(JSON.parse((await saved(page))!)).toEqual([expect.objectContaining({ items: [] })]);
    expect(native).toEqual([]);
});

test('짧은 대화는 요약 요청 없이 화면에 이유를 알린다', async ({ page }) => {
    const native = await prepare(page);
    const requests: string[] = [];
    await page.route('**/api/summarize', route => {
        requests.push(route.request().method());
        return route.abort();
    });
    await page.getByRole('button', { name: '요약', exact: true }).click();
    await expect(page.getByTestId('app-toast')).toContainText('대화 내용이 너무 적어 요약할 수 없습니다.');
    expect(requests).toEqual([]);
    expect(native).toEqual([]);
});
