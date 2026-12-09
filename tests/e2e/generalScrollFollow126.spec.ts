import { expect, test } from '@playwright/test';

// #126: general (non-interview) mode follows new translations to the bottom
// by default, pauses as soon as the user scrolls up, resumes near the bottom
// or via the "최신으로" button, and the bottom auto-scroll button remains the
// explicit master switch (off = never follow).
test('general mode follow follows, pauses on wheel-up, resumes, and honours the master switch (#126)', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('global_class_settings', JSON.stringify({
      driveBackupMode: 'manual', audioCacheEnabled: true,
      recordOriginalEnabled: true, interviewTargets: ['ko', 'en'],
    }));
    const realFetch = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const json = (payload: unknown) => new Response(JSON.stringify(payload), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
      if (url.includes('/api/detect-language')) return json({ code: 'en' });
      if (url.includes('/api/translate')) {
        const body = JSON.parse(String(init?.body || '{}'));
        await new Promise((resolve) => setTimeout(resolve, 50 + (String(body.text || '').length % 5) * 30));
        return json({ translated: 'KO:' + body.text });
      }
      return realFetch(input, init);
    };
  });

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const pane = page.getByTestId('conversation-scroll');
  const bottom = () => pane.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);

  // Default: following is ON in general mode (previously locked by default).
  await expect(pane).toHaveAttribute('data-following-latest', 'true');

  // Enter text mode via the real long-press gesture on the main button.
  const mainButton = page.getByTitle(/길게 눌러 키보드 모드/);
  const mainBox = await mainButton.boundingBox();
  expect(mainBox).toBeTruthy();
  await page.mouse.move(mainBox!.x + mainBox!.width / 2, mainBox!.y + mainBox!.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(750);
  await page.mouse.up();
  const textInput = page.locator('#translation-input');
  await expect(textInput).toBeVisible();

  const send = async (value: string) => {
    await textInput.fill(value);
    await textInput.press('Enter');
  };
  for (let i = 0; i < 12; i++) {
    await send(`General classroom statement ${i}: explain clearly how this works while keeping the translation relevant.`);
  }
  await expect(page.getByText(/General classroom statement 11/)).toBeVisible();
  await expect.poll(bottom).toBeLessThanOrEqual(64);
  await expect(pane).toHaveAttribute('data-following-latest', 'true');

  // Wheel up: following pauses immediately and new rows must not steal it back.
  const bounds = await pane.boundingBox();
  expect(bounds).toBeTruthy();
  await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
  await page.mouse.wheel(0, -610);
  await expect(pane).toHaveAttribute('data-following-latest', 'false');
  const pausedTop = await pane.evaluate((el) => el.scrollTop);

  await send('A newly translated general statement while the user reads above.');
  await expect(page.getByText(/A newly translated general statement/)).toBeVisible();
  await expect(page.getByTestId('scroll-latest-button')).toBeVisible();
  await expect.poll(async () => pane.evaluate((el) => el.scrollTop)).toBe(pausedTop);

  // "최신으로" button resumes following at the bottom.
  await page.getByTestId('scroll-latest-button').click();
  await expect(pane).toHaveAttribute('data-following-latest', 'true');
  await expect.poll(bottom).toBeLessThanOrEqual(64);
  await expect(page.getByTestId('scroll-latest-button')).toHaveCount(0);

  // Wheel back up, then wheel to the bottom: following resumes by itself.
  const nextBounds = await pane.boundingBox();
  await page.mouse.move(nextBounds!.x + nextBounds!.width / 2, nextBounds!.y + nextBounds!.height / 2);
  await page.mouse.wheel(0, -430);
  await expect(pane).toHaveAttribute('data-following-latest', 'false');
  await page.mouse.wheel(0, 2000);
  await expect.poll(bottom).toBeLessThanOrEqual(64);
  await expect(pane).toHaveAttribute('data-following-latest', 'true');

  // Master switch OFF: never follow, and no "최신으로" button is offered.
  await page.getByTitle('자동 스크롤 끄기').click();
  await expect(pane).toHaveAttribute('data-following-latest', 'false');
  const lockedTop = await pane.evaluate((el) => el.scrollTop);
  await send('Another statement while auto-scroll is explicitly turned off.');
  await expect(page.getByText(/Another statement while auto-scroll/)).toBeVisible();
  await expect.poll(async () => pane.evaluate((el) => el.scrollTop)).toBe(lockedTop);
  await expect(page.getByTestId('scroll-latest-button')).toHaveCount(0);

  // Master switch back ON: following resumes at the latest content.
  await page.getByTitle('자동 스크롤 켜기').click();
  await expect(pane).toHaveAttribute('data-following-latest', 'true');
  await expect.poll(bottom).toBeLessThanOrEqual(64);
});
