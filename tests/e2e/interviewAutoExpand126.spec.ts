import { expect, test } from '@playwright/test';

function seedMocks(page: import('@playwright/test').Page, autoExpand: boolean | null) {
  return page.addInitScript((seed: boolean | null) => {
    localStorage.setItem('global_class_settings', JSON.stringify({
      driveBackupMode: 'manual', audioCacheEnabled: true,
      recordOriginalEnabled: true, interviewTargets: ['ko', 'en'],
    }));
    if (seed !== null) {
      localStorage.setItem('global-classroom-answer-autoexpand-v1', seed ? 'true' : 'false');
    }
    const realFetch = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const json = (payload: unknown) => new Response(JSON.stringify(payload), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
      if (url.includes('/api/detect-language')) return json({ code: 'en' });
      if (url.includes('/api/interview-answer')) {
        const body = JSON.parse(String(init?.body || '{}'));
        const text = String(body.text || '');
        // One slow answer proves loading rows also auto-expand (#126).
        if (text.includes('slowly')) {
          await new Promise((resolve) => setTimeout(resolve, 600));
        }
        return json({
          shouldAnswer: true,
          answer: 'I would answer clearly and concisely with a concrete example.',
          language: 'en',
        });
      }
      if (url.includes('/api/translate')) {
        const body = JSON.parse(String(init?.body || '{}'));
        return json({ translated: 'KO:' + body.text });
      }
      return realFetch(input, init);
    };
  }, autoExpand);
}

test('answers stay collapsed by default and toggle per row (#126)', async ({ page }) => {
  await seedMocks(page, null);
  await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
  const input = page.getByRole('textbox', { name: '인터뷰 텍스트 입력' });
  await input.fill('What is your greatest strength?');
  await input.press('Enter');

  const row = page.getByTestId('interview-row').first();
  await expect(row.getByTestId('answer-row-toggle')).toContainText('답변 보기', { timeout: 12000 });
  await expect(row.getByTestId('suggested-answer')).toHaveCount(0);

  await row.getByTestId('answer-row-toggle').click();
  await expect(row.getByTestId('suggested-answer')).toContainText('I would answer clearly');

  await row.getByTestId('answer-row-toggle').click();
  await expect(row.getByTestId('suggested-answer')).toHaveCount(0);
});

test('auto-expand expands loading and ready answers, per-row collapse still works (#126)', async ({ page }) => {
  await seedMocks(page, true);
  await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
  const input = page.getByRole('textbox', { name: '인터뷰 텍스트 입력' });
  const send = async (value: string) => {
    await input.fill(value);
    await input.press('Enter');
  };

  // Loading state is already expanded, without any click.
  await send('Please describe your experience slowly and in detail.');
  const firstRow = page.getByTestId('interview-row').first();
  await expect(firstRow.getByTestId('suggested-answer')).toBeVisible({ timeout: 12000 });
  await expect(firstRow.getByTestId('answer-assist-loading')).toBeVisible();
  await expect(firstRow.getByTestId('suggested-answer-text')).toContainText('I would answer clearly', { timeout: 12000 });

  // Manual collapse still works for that row...
  await firstRow.getByTestId('answer-row-toggle').click();
  await expect(firstRow.getByTestId('suggested-answer')).toHaveCount(0);

  // ...while the restored preference expands the next answer by itself
  // (the seeded localStorage value above is what a reload would restore).
  await send('What will you bring to this team?');
  const secondRow = page.getByTestId('interview-row').nth(1);
  await expect(secondRow.getByTestId('suggested-answer-text')).toContainText('I would answer clearly', { timeout: 12000 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('textbox', { name: '인터뷰 텍스트 입력' })).toBeVisible();
  await send('After reload, does the answer expand again?');
  await expect(page.getByTestId('interview-row').first().getByTestId('suggested-answer-text'))
    .toContainText('I would answer clearly', { timeout: 12000 });
});

test('settings toggle persists across reload (#126)', async ({ page }) => {
  await seedMocks(page, null);
  await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });

  await page.getByRole('button', { name: '인터뷰 설정' }).click();
  const toggle = page.getByTestId('answer-autoexpand-toggle');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('global-classroom-answer-autoexpand-v1')))
    .toBe('true');
  await page.locator('div.fixed.inset-0').getByRole('button').first().click();

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('textbox', { name: '인터뷰 텍스트 입력' })).toBeVisible();
  await page.getByRole('button', { name: '인터뷰 설정' }).click();
  await expect(page.getByTestId('answer-autoexpand-toggle')).toHaveAttribute('aria-pressed', 'true');

  // Turning it back off persists the default as well.
  await page.getByTestId('answer-autoexpand-toggle').click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('global-classroom-answer-autoexpand-v1')))
    .toBe('false');
});
