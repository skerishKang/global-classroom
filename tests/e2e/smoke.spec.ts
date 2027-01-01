import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.clear();
  });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
});

test('헤더는 현재 모드별 액션을 노출하고 새창 액션은 제거된 상태다', async ({ page }) => {
  const header = page.locator('header');

  await expect(header.getByRole('button', { name: /새 대화/ }).first()).toBeVisible();
  await expect(header.getByRole('button', { name: /내보내기/ })).toBeVisible();
  await expect(header.getByRole('button', { name: /로그인|Login|Google로 로그인/ })).toBeVisible({ timeout: 10000 });
  await expect(header.getByRole('button', { name: '대화 기록' })).toHaveCount(0);
  await expect(header.getByRole('button', { name: '새창' })).toHaveCount(0);

  await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
  const interviewHeader = page.locator('header');
  await expect(interviewHeader.getByRole('button', { name: '대화 기록' })).toBeVisible();
  await expect(interviewHeader.getByRole('button', { name: '인터뷰 설정' })).toBeVisible();
  await expect(interviewHeader.getByRole('button', { name: /로그인|Login|Google로 로그인/ })).toBeVisible();
});

test('새 대화를 만들고, 대화 기록에서 선택한 세션을 불러온다', async ({ page }) => {
  // #194: 빈 대화는 더 이상 목록에 쌓이지 않으므로, 내용이 있는 대화 두 개로 시작한다.
  await page.addInitScript(() => {
    if (localStorage.getItem('global_classroom_sessions')) return;
    const now = Date.now();
    localStorage.setItem('global_classroom_sessions', JSON.stringify([
      { id: 'seed-earlier', createdAt: now - 2000, updatedAt: now - 2000, title: '첫 대화',
        items: [{ id: 'seed-1', original: 'First sentence.', translated: '첫 문장입니다.', isTranslating: false, timestamp: now - 2000 }] },
      { id: 'seed-latest', createdAt: now - 1000, updatedAt: now - 1000, title: '둘째 대화',
        items: [{ id: 'seed-2', original: 'Second sentence.', translated: '둘째 문장입니다.', isTranslating: false, timestamp: now - 1000 }] },
    ]));
  });
  await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
  const header = page.locator('header');

  const newChatButton = header.getByRole('button', { name: /새 대화/ }).first();
  await expect(newChatButton).toBeVisible();
  await newChatButton.click();
  const confirm = page.getByRole('alertdialog');
  if (await confirm.count()) await confirm.getByRole('button', { name: /새 대화/ }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('global_classroom_sessions') || '[]').length)).toBeGreaterThanOrEqual(3);

  await header.getByRole('button', { name: '대화 기록' }).click();
  await expect(page.getByRole('heading', { name: '대화 기록' })).toBeVisible();

  const localCount = page.getByText(/이 브라우저에 자동 저장된 대화:/).first();
  const countText = (await localCount.innerText()).replace(/\s+/g, ' ');
  const match = countText.match(/자동 저장된 대화:\s*(\d+)/);
  expect(match).not.toBeNull();
  expect(Number(match![1])).toBeGreaterThanOrEqual(2);

  const targetTitle = '첫 대화';
  const historyModal = page.getByRole('heading', { name: '대화 기록' }).locator('..').locator('..');
  await historyModal.getByRole('button').filter({ hasText: targetTitle }).first().click();
  await expect(historyModal).toContainText(targetTitle);

  const loadButton = historyModal.getByRole('button', { name: '불러오기' });
  await expect(loadButton).toBeEnabled();
  await loadButton.click();

  await expect(page.getByRole('heading', { name: '대화 기록' })).toHaveCount(0);
});

test('페이지에 Loading... 텍스트가 노출되지 않는다', async ({ page }) => {
  await expect(page.getByText('Loading...')).toHaveCount(0);
});

test('카메라 촬영 후 즉시 닫히고 텍스트 없음도 토스트 표시', async ({ page }) => {
  page.on('dialog', async (dialog) => {
    await dialog.dismiss();
  });

  await page.addInitScript(() => {
    const track = { stop: () => {} } as unknown as MediaStreamTrack;
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    const mediaDevices = (navigator as any).mediaDevices || {};
    (navigator as any).mediaDevices = mediaDevices;
    mediaDevices.getUserMedia = async () => stream;

    try {
      const originalDrawImage = (CanvasRenderingContext2D.prototype as any).drawImage;
      (CanvasRenderingContext2D.prototype as any).drawImage = function (...args: any[]) {
        try {
          return originalDrawImage.apply(this, args);
        } catch {
          return;
        }
      };
    } catch {
    }

    const originalToBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback: BlobCallback, type?: string, quality?: any) {
      try {
        const blob = new Blob(['test'], { type: type || 'image/jpeg' });
        callback(blob);
      } catch (e) {
        originalToBlob.call(this, callback, type, quality);
      }
    };

    try {
      Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 1280 });
      Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, get: () => 720 });
    } catch {
    }
  });

  await page.route('**/api/vision', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ originalText: '', translatedText: '' }),
    });
  });

  await page.reload({ waitUntil: 'domcontentloaded' });

  await page.getByRole('button', { name: '칠판 촬영' }).click();

  const cameraClose = page.getByRole('button', { name: '카메라 닫기' });
  await expect(cameraClose).toBeVisible({ timeout: 10000 });

  // The stubbed getUserMedia stream has no real media pipeline, so the browser
  // never emits `loadedmetadata`; the app gates its shutter on that event. Fire
  // it the way a real camera stream would, then the shutter must become usable.
  const shutter = page.getByRole('button', { name: '촬영', exact: true });
  await expect(shutter).toBeDisabled();
  await page.locator('video').evaluate((video) => video.dispatchEvent(new Event('loadedmetadata')));
  await expect(shutter).toBeEnabled();
  await shutter.click();

  await expect(page.getByText('촬영 완료')).toBeVisible({ timeout: 10000 });
  await expect(page.getByRole('button', { name: '원래 페이지로 돌아가기' })).toBeVisible({ timeout: 10000 });

  await page.getByRole('button', { name: '원래 페이지로 돌아가기' }).click();
  await expect(cameraClose).toHaveCount(0);

  await expect(page.getByText('텍스트 없음')).toBeVisible({ timeout: 10000 });
});
