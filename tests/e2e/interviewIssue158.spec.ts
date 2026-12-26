import { expect, test } from '@playwright/test';

for (const example of [
  { mode: 'mic', name: 'NotAllowedError', status: 429, message: '마이크 사용이 차단되었습니다. 브라우저에서 이 사이트의 마이크 사용을 허용해 주세요.' },
  { mode: 'mic', name: 'NotFoundError', status: 429, message: '소리 입력 장치를 찾지 못했습니다. 마이크를 연결한 뒤 다시 시도해 주세요.' },
  { mode: 'system', name: '', status: 429, message: '사용 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.' },
  { mode: 'system', name: '', status: 502, message: '연결하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.' },
  { mode: 'system', name: '', status: 429, message: 'You’ve reached the usage limit. Please try again later.', lang: 'en' },
]) {
  test(`인터뷰 오류: ${example.name || example.status} (${example.lang || 'ko'})`, async ({ page }) => {
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, route => route.abort());
    await page.route('**/auth/me', route => route.fulfill({ status: 401, json: { authenticated: false } }));
    await page.route('**/api/live-token', route => route.fulfill({
      status: example.status, json: { error: 'quota_fixture', detail: 'private_fixture' },
    }));
    await page.addInitScript(({ mode, name, lang }) => {
      localStorage.setItem('global_class_settings', JSON.stringify({ audioInputMode: mode }));
      localStorage.setItem('global_class_ui_lang', lang || 'ko');
      Object.defineProperty(window, 'SpeechRecognition', { value: undefined, configurable: true });
      Object.defineProperty(window, 'webkitSpeechRecognition', { value: undefined, configurable: true });
      Object.defineProperty(navigator, 'mediaDevices', { value: {
        getDisplayMedia: async () => { throw new DOMException('private_fixture', 'AbortError'); },
        getUserMedia: async () => { throw new DOMException('private_fixture', name || 'NotAllowedError'); },
      } });
    }, { mode: example.mode, name: example.name, lang: example.lang ?? 'ko' });
    await page.goto('/interview');
    await page.getByTitle(example.lang === 'en' ? 'Turn on mic' : '마이크 켜기', { exact: true }).click();
    await expect(page.getByTestId('interview-status')).toHaveText(example.lang === 'en' ? 'Error' : '오류');
    await expect(page.getByText(example.message, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: example.lang === 'en' ? 'Retry' : '재시도' })).toBeVisible();
    await expect(page.locator('body')).not.toContainText(/private_fixture|quota_fixture|Gemini|Groq|Whisper|fallback|NotAllowedError/i);
  });
}
