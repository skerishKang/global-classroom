import { expect, test } from '@playwright/test';

// #130: interview focus mode hides header/service tabs/tools, the language
// card, and the auto-expand bar; the conversation grows; follow (#126),
// auto-expand, bottom controls, and the composer keep working; Esc exits;
// a reload starts with focus off. Runs on desktop and Pixel 5 projects.
test('focus mode hides chrome, grows conversation, keeps follow/auto-expand, Esc exits, reload starts off (#130)', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('global_class_settings', JSON.stringify({
      driveBackupMode: 'manual', audioCacheEnabled: true,
      recordOriginalEnabled: true, interviewTargets: ['ko', 'en'],
    }));
    // Auto-expand ON from the start: focus mode must keep applying it (#130).
    localStorage.setItem('global-classroom-answer-autoexpand-v1', 'true');
    const realFetch = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const json = (payload: unknown) => new Response(JSON.stringify(payload), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
      if (url.includes('/api/detect-language')) return json({ code: 'en' });
      if (url.includes('/api/interview-answer')) {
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
  });

  await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
  const pane = page.getByTestId('conversation-scroll');
  const focusToggle = page.getByTestId('interview-focus-toggle');
  const header = page.locator('header');
  const bottom = () => pane.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  const paneHeight = () => pane.evaluate((el) => el.clientHeight);

  // Normal layout first: chrome and the auto-expand bar are visible.
  await expect(header).toBeVisible();
  await expect(page.getByRole('navigation', { name: '서비스 메뉴' })).toBeVisible();
  await expect(page.getByTestId('interview-routing-source')).toBeVisible();
  await expect(page.getByTestId('answer-autoexpand-inline-toggle')).toBeVisible();
  await expect(focusToggle).toBeVisible();
  await expect(focusToggle).toHaveAttribute('aria-pressed', 'false');
  await expect(focusToggle).toHaveAttribute('aria-label', '집중 모드 켜기');
  const normalHeight = await paneHeight();

  // Enter focus: chrome/bar hide, conversation grows, essentials stay.
  await focusToggle.click();
  await expect(focusToggle).toHaveAttribute('aria-pressed', 'true');
  await expect(focusToggle).toHaveAttribute('aria-label', '집중 모드 끄기');
  await expect(header).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: '서비스 메뉴' })).toHaveCount(0);
  await expect(page.getByTestId('interview-routing-source')).toHaveCount(0);
  await expect(page.getByTestId('answer-autoexpand-inline-toggle')).toHaveCount(0);
  await expect.poll(paneHeight).toBeGreaterThan(normalHeight);
  await expect(page.getByRole('textbox', { name: '인터뷰 텍스트 입력' })).toBeVisible();
  await expect(page.getByTitle(/마이크 켜기|마이크 끄기/)).toBeVisible();

  // Follow + auto-expand keep working inside focus mode.
  const input = page.getByRole('textbox', { name: '인터뷰 텍스트 입력' });
  const send = async (value: string) => {
    await input.fill(value);
    await input.press('Enter');
  };
  for (let i = 0; i < 12; i++) {
    await send(`English focus question ${i}: explain clearly how you would approach this situation in detail.`);
  }
  await expect(page.getByTestId('interview-row')).toHaveCount(12);
  await expect(pane).toHaveAttribute('data-following-latest', 'true');
  await expect.poll(bottom).toBeLessThanOrEqual(64);
  await expect(page.getByTestId('interview-row').first().getByTestId('suggested-answer-text'))
    .toContainText('I would answer clearly', { timeout: 12000 });

  // Pause by wheel inside focus; new content must not steal the position.
  const bounds = await pane.boundingBox();
  expect(bounds).toBeTruthy();
  await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
  await page.mouse.wheel(0, -610);
  await expect(pane).toHaveAttribute('data-following-latest', 'false');
  const pausedTop = await pane.evaluate((el) => el.scrollTop);
  await send('A newly recognized English statement while focus mode is paused above.');
  await expect(page.getByTestId('interview-row')).toHaveCount(13);
  await expect.poll(async () => pane.evaluate((el) => el.scrollTop)).toBe(pausedTop);

  // Exit via the floating button: layout returns, paused position preserved.
  await focusToggle.click();
  await expect(focusToggle).toHaveAttribute('aria-pressed', 'false');
  await expect(header).toBeVisible();
  await expect(page.getByTestId('answer-autoexpand-inline-toggle')).toBeVisible();
  await expect.poll(async () => pane.evaluate((el) => el.scrollTop)).toBe(pausedTop);
  await expect.poll(paneHeight).toBe(normalHeight);

  // Re-enter, then leave with Escape (desktop keyboard path).
  await focusToggle.click();
  await expect(header).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(focusToggle).toHaveAttribute('aria-pressed', 'false');
  await expect(header).toBeVisible();

  // Reload always starts with focus off.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('interview-focus-toggle')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('header')).toBeVisible();
});

test('general (non-interview) mode has no focus toggle and keeps its header (#130)', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('header')).toBeVisible();
  await expect(page.getByTestId('interview-focus-toggle')).toHaveCount(0);
});
