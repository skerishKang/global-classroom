import { test, expect, type BrowserContext, type Page } from '@playwright/test';

// #150: every readable label is at least 12px, meets 4.5:1 contrast against its
// composited background, and never forces horizontal overflow. Screens are
// exercised at 390x844 and 1024x768 with all /auth/* and /api/* traffic stubbed
// on the page so no external AI or login request leaves the browser.
// oklch/oklab/color() values from Tailwind v4 are resolved through a canvas.

test.use({ headless: true });

const PROJECT_BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:5180';
const MEMBER = {
  authenticated: true,
  user: { ref: '0123456789ab', name: 'Kim Minseo', picture: '', email: 'member@example.test', emailVerified: true },
};

async function stubSessionAndApi(context: BrowserContext, signedIn: boolean) {
  await context.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
  await context.route('**/auth/me', (route) =>
    route.fulfill(signedIn
      ? { status: 200, contentType: 'application/json', body: JSON.stringify(MEMBER) }
      : { status: 401, contentType: 'application/json', body: JSON.stringify({ authenticated: false }) }));
  await context.route('**/auth/logout', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, revoked: true }) }));
  await context.route('**/auth/login**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>stub login</body></html>' }));
  await context.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const json = (payload: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(request.postData() || '{}'); } catch { /* not JSON */ }
    if (url.pathname.endsWith('/api/detect-language')) {
      const text = String(body.text || '');
      return json({ code: /[가-힣]/.test(text) ? 'ko' : 'en' });
    }
    if (url.pathname.endsWith('/api/translate')) {
      return json({ translated: '번역: ' + String(body.text || '') });
    }
    if (url.pathname.endsWith('/api/interview-answer')) {
      return json({
        shouldAnswer: true,
        answer: 'I would give a clear, concrete example from my experience and explain the result.',
        language: 'en',
      });
    }
    if (url.pathname.endsWith('/api/transcribe-accounts')) {
      return json({ accounts: { '1': true, '2': false }, defaultAccount: '1' });
    }
    if (url.pathname.endsWith('/api/transcribe-file')) {
      return json({
        text: '안녕하세요 반갑습니다.',
        words: [
          { speaker: 'spk_1', text: '안녕하세요', start: 0.4, end: 1.2 },
          { speaker: 'spk_1', text: '반갑습니다.', start: 1.3, end: 2.0 },
        ],
      });
    }
    return json({ ok: true });
  });
}

async function waitReady(page: Page, signedIn: boolean) {
  await page.waitForLoadState('domcontentloaded');
  if (signedIn) {
    await page.locator('header button').filter({ hasText: /^K$/ }).waitFor({ state: 'visible', timeout: 10000 });
  } else {
    await page.waitForTimeout(800);
  }
}

async function enterTextMode(page: Page) {
  const mainButton = page.getByTitle(/길게 눌러 키보드 모드/);
  const box = await mainButton.boundingBox();
  if (!box) throw new Error('main button not found');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(750);
  await page.mouse.up();
  const input = page.locator('#translation-input');
  await input.waitFor({ state: 'visible', timeout: 5000 });
  return input;
}

type Metrics = {
  checked: number;
  small: string[];
  contrast: string[];
  docOverflow: number;
  offscreen: string[];
};

async function audit(page: Page): Promise<Metrics> {
  return await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const cache = new Map<string, [number, number, number, number]>();
    // Canvas resolves oklch()/oklab()/color()/rgb()/hex() to sRGB bytes.
    const parseColor = (css: string): [number, number, number, number] => {
      if (!css) return [0, 0, 0, 0];
      const cached = cache.get(css);
      if (cached) return cached;
      let out: [number, number, number, number] = [0, 0, 0, 0];
      if (css !== 'transparent') {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = '#000000';
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        out = [d[0], d[1], d[2], d[3] / 255];
      }
      cache.set(css, out);
      return out;
    };
    const over = (fg: number[], bg: number[]): [number, number, number, number] => {
      const a = fg[3];
      return [
        fg[0] * a + bg[0] * (1 - a),
        fg[1] * a + bg[1] * (1 - a),
        fg[2] * a + bg[2] * (1 - a),
        1,
      ];
    };
    const lum = (rgb: number[]) => {
      const conv = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * conv(rgb[0]) + 0.7152 * conv(rgb[1]) + 0.0722 * conv(rgb[2]);
    };
    const ratio = (a: number[], b: number[]) => {
      const l1 = lum(a);
      const l2 = lum(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const gradientColor = (image: string) => {
      if (!image || image === 'none') return null;
      const m = image.match(/(rgba?\([^)]*\)|oklch\([^)]*\)|oklab\([^)]*\)|color\([^)]*\)|#[0-9a-fA-F]{3,8})/);
      return m ? parseColor(m[1]) : null;
    };
    const backgroundFor = (el: Element) => {
      const chain: Element[] = [];
      for (let n: Element | null = el; n; n = n.parentElement) chain.push(n);
      chain.reverse();
      let bg: [number, number, number, number] = [255, 255, 255, 1];
      for (const n of chain) {
        const cs = getComputedStyle(n);
        const bc = parseColor(cs.backgroundColor);
        if (bc[3] > 0) bg = over(bc, bg);
        const gc = gradientColor(cs.backgroundImage);
        if (gc && gc[3] > 0) bg = over(gc, bg);
      }
      return bg;
    };
    const opacityFor = (el: Element) => {
      let op = 1;
      for (let n: Element | null = el; n; n = n.parentElement) {
        const value = parseFloat(getComputedStyle(n).opacity);
        if (Number.isFinite(value)) op *= value;
      }
      return op;
    };
    const visible = (el: Element) => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
      if (parseFloat(cs.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const isDisabled = (el: Element) =>
      Boolean(el.closest('button:disabled, input:disabled, select:disabled, textarea:disabled, fieldset:disabled, [aria-disabled="true"]'));
    const isPureIcon = (el: Element, text: string) => {
      if (el.closest('svg')) return true;
      if (/^[\p{Extended_Pictographic}\p{Emoji_Component}\uFE0F\u200D\s]+$/u.test(text)) return true;
      return false;
    };

    const nodes: Element[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (/^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA)$/i.test(parent.tagName)) return NodeFilter.FILTER_REJECT;
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const seen = new Set<Element>();
    let current: Node | null;
    while ((current = walker.nextNode())) {
      const el = current.parentElement;
      if (!el || seen.has(el)) continue;
      seen.add(el);
      nodes.push(el);
    }
    // A select's visible text is its selected option, not a layout box child.
    for (const select of document.querySelectorAll('select')) {
      if (!seen.has(select) && visible(select) && parseFloat(getComputedStyle(select).opacity)) {
        const option = select.options[select.selectedIndex];
        if (option && option.textContent?.trim()) {
          seen.add(select);
          nodes.push(select);
        }
      }
    }

    const small: string[] = [];
    const contrast: string[] = [];
    const offscreen: string[] = [];
    let checked = 0;
    for (const el of nodes) {
      if (!visible(el) || isDisabled(el)) continue;
      let text = '';
      if (el.tagName === 'SELECT') {
        const option = (el as HTMLSelectElement).options[(el as HTMLSelectElement).selectedIndex];
        text = option ? option.textContent!.trim() : '';
      } else {
        text = Array.from(el.childNodes)
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => n.nodeValue || '')
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
      }
      if (!text || isPureIcon(el, text)) continue;
      const cs = getComputedStyle(el);
      const fontSize = parseFloat(cs.fontSize);
      const rect = el.getBoundingClientRect();
      const label = `"${text.slice(0, 60)}" <${el.tagName.toLowerCase()}>`;
      checked += 1;
      if (fontSize < 11.99) small.push(`${fontSize}px ${label}`);
      const bg = backgroundFor(el);
      const fgRaw = parseColor(cs.color);
      const op = opacityFor(el);
      const fg = over([fgRaw[0], fgRaw[1], fgRaw[2], fgRaw[3] * op], bg);
      const cr = ratio(fg, bg);
      if (cr < 4.5 - 0.001) {
        contrast.push(`${cr.toFixed(2)}:1 ${label} fg=${cs.color} bg=rgb(${Math.round(bg[0])},${Math.round(bg[1])},${Math.round(bg[2])}) opacity=${op.toFixed(2)}`);
      }
      if (rect.right > window.innerWidth + 1 || rect.left < -1) {
        const scroller = el.closest('.overflow-x-auto, .overflow-x-scroll');
        if (!scroller) offscreen.push(`${label} [${Math.round(rect.left)}..${Math.round(rect.right)}]`);
      }
    }
    const docWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
    return {
      checked,
      small,
      contrast,
      docOverflow: docWidth - window.innerWidth,
      offscreen,
    };
  });
}

type ScreenConfig = { signedIn: boolean; prepare: (page: Page) => Promise<void> };

function screenConfigs(baseURL: string): Record<string, ScreenConfig> {
  return {
    first: {
      signedIn: false,
      prepare: async (page) => {
        await page.goto(baseURL + '/', { waitUntil: 'domcontentloaded' });
        await waitReady(page, false);
      },
    },
    conversation: {
      signedIn: false,
      prepare: async (page) => {
        await page.goto(baseURL + '/', { waitUntil: 'domcontentloaded' });
        await waitReady(page, false);
        const input = await enterTextMode(page);
        const send = async (value: string) => {
          await input.fill(value);
          await input.press('Enter');
        };
        await send("Good morning, everyone. Let's begin today's lesson.");
        await page.getByText('번역: Good morning').waitFor({ state: 'visible' });
        await send('오늘은 날씨와 계절에 대해 이야기해 봅시다.');
        await page.getByText('번역: 오늘은 날씨').waitFor({ state: 'visible' });
      },
    },
    interview: {
      signedIn: false,
      prepare: async (page) => {
        await page.goto(baseURL + '/interview', { waitUntil: 'domcontentloaded' });
        await waitReady(page, false);
        const input = page.getByRole('textbox', { name: '인터뷰 텍스트 입력' });
        await input.waitFor({ state: 'visible' });
        await input.fill('Tell me about a time you solved a difficult problem.');
        await input.press('Enter');
        await page.getByText('번역: Tell me about').waitFor({ state: 'visible' });
        const toggle = page.getByTestId('answer-row-toggle');
        await toggle.waitFor({ state: 'visible', timeout: 12000 });
        await toggle.click();
        await page.getByTestId('suggested-answer-text').waitFor({ state: 'visible', timeout: 5000 });
      },
    },
    transcribe: {
      signedIn: false,
      prepare: async (page) => {
        await page.goto(baseURL + '/transcribe', { waitUntil: 'domcontentloaded' });
        await page.getByRole('heading', { name: '정밀 음성 전사' }).waitFor({ state: 'visible' });
        await page.locator('input[type="file"]').setInputFiles({
          name: 'sample.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from([0x49, 0x44, 0x33]),
        });
        await page.getByRole('button', { name: '정밀 전사 시작' }).click();
        await page.getByRole('textbox', { name: '전사 구간 1' }).waitFor({ state: 'visible' });
      },
    },
    settings: {
      signedIn: true,
      prepare: async (page) => {
        await page.goto(baseURL + '/', { waitUntil: 'domcontentloaded' });
        await waitReady(page, true);
        await page.locator('header button').filter({ hasText: /^K$/ }).click();
        await page.getByRole('button', { name: '설정', exact: true }).click();
        await page.getByRole('heading', { name: '설정', exact: true }).waitFor({ state: 'visible' });
      },
    },
    history: {
      signedIn: true,
      prepare: async (page) => {
        await page.goto(baseURL + '/', { waitUntil: 'domcontentloaded' });
        await waitReady(page, true);
        await page.locator('header button').filter({ hasText: /^K$/ }).click();
        await page.getByRole('button', { name: '학습 기록', exact: true }).click();
        await page.getByRole('heading', { name: '이전 히스토리' }).waitFor({ state: 'visible' });
      },
    },
    liveSharing: {
      signedIn: true,
      prepare: async (page) => {
        await page.goto(baseURL + '/', { waitUntil: 'domcontentloaded' });
        await waitReady(page, true);
        await page.locator('header button[title*="실시간 강의 공유"]').click();
        await page.getByRole('heading', { name: /실시간 강의 공유/ }).waitFor({ state: 'visible' });
      },
    },
  };
}

async function expectInterviewComposerGap(page: Page, where: string) {
  const toggle = page.getByTestId('interview-focus-toggle');
  const composer = page.getByRole('textbox', { name: '인터뷰 텍스트 입력' });
  const gap = async (label: string) => {
    await expect(toggle, `${where} ${label}: focus toggle`).toBeVisible();
    await expect(composer, `${where} ${label}: composer`).toBeVisible();
    const rects = await page.evaluate(() => {
      const textarea = document.querySelector('textarea[aria-label="인터뷰 텍스트 입력"]');
      const box = textarea?.closest('div.rounded-2xl');
      const button = document.querySelector('[data-testid="interview-focus-toggle"]');
      if (!box || !button) return null;
      const b = box.getBoundingClientRect();
      const t = button.getBoundingClientRect();
      return { composerTop: b.top, toggleBottom: t.bottom };
    });
    expect(rects, `${where} ${label}: composer/toggle rects`).not.toBeNull();
    expect(rects!.composerTop - rects!.toggleBottom, `${where} ${label}: focus toggle bottom to composer top gap (px)`).toBeGreaterThanOrEqual(8);
  };
  await gap('normal');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await gap('focus');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
}

test('every screen keeps readable text at 12px+, 4.5:1 contrast, and no horizontal overflow at 390 and 1024 (#150)', async ({ browser }) => {
  test.setTimeout(240_000);
  const baseURL = PROJECT_BASE_URL;
  const viewports = [
    { width: 390, height: 844 },
    { width: 1024, height: 768 },
  ];
  for (const viewport of viewports) {
    const screens = screenConfigs(baseURL);
    for (const [name, config] of Object.entries(screens)) {
      const context = await browser.newContext({
        baseURL,
        serviceWorkers: 'block',
        viewport,
        deviceScaleFactor: 1,
      });
      const page = await context.newPage();
      try {
        await stubSessionAndApi(context, config.signedIn);
        await config.prepare(page);
        await page.waitForTimeout(350);
        const metrics = await audit(page);
        const where = `${name}-${viewport.width}`;
        expect(metrics.checked, `${where}: readable text nodes audited`).toBeGreaterThan(0);
        expect(metrics.small, `${where}: text smaller than 12px`).toEqual([]);
        expect(metrics.contrast, `${where}: text below 4.5:1 contrast`).toEqual([]);
        expect(metrics.docOverflow, `${where}: document horizontal overflow (px)`).toBeLessThanOrEqual(0);
        expect(metrics.offscreen, `${where}: text outside the viewport horizontally`).toEqual([]);
        if (name === 'interview') await expectInterviewComposerGap(page, where);
      } finally {
        await context.close();
      }
    }
  }
});
