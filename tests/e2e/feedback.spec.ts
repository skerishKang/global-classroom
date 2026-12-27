import { expect, test, type Page, type Route } from '@playwright/test';

const member = {
    ref: '0123456789ab',
    name: 'Sample',
    picture: '',
    email: 'sample@example.test',
    emailVerified: true,
    accountId: 'sub_e2e_member_1',
};

const COPY = {
    ko: {
        interviewSettings: '인터뷰 설정',
        settings: '설정',
        title: '의견 보내기',
        notice: '적은 글과 계정 번호만 보냅니다. 번역 내용은 함께 보내지 않습니다.',
        loginPrompt: '로그인하면 의견을 보낼 수 있습니다.',
        login: '로그인',
        inputLabel: '의견 내용',
        categories: ['오류', '불편', '기능 제안', '기타'],
        placeholder: '어떤 점을 알려 주시겠어요?',
        remaining: (n: number) => `${n}자 남음`,
        send: '보내기',
        success: '의견을 받았습니다. 고맙습니다.',
        daily: '오늘은 더 보낼 수 없습니다. 내일 다시 보내 주세요.',
        failed: '지금은 보낼 수 없습니다. 잠시 뒤 다시 시도해 주세요.',
    },
    en: {
        interviewSettings: 'Interview settings',
        settings: 'Settings',
        title: 'Send feedback',
        notice: 'Only your message and account number are sent. Translation content is not included.',
        loginPrompt: 'Log in to send feedback.',
        login: 'Log in',
        inputLabel: 'Feedback message',
        categories: ['Bug', 'Inconvenient', 'Feature request', 'Other'],
        placeholder: 'What would you like to tell us?',
        remaining: (n: number) => `${n} characters left`,
        send: 'Send',
        success: 'Thank you. We received your feedback.',
        daily: 'You cannot send more today. Please try again tomorrow.',
        failed: 'We cannot send it right now. Please try again later.',
    },
    ru: {
        interviewSettings: 'Настройки интервью',
        settings: 'Настройки',
        title: 'Отправить отзыв',
        notice: 'Отправляются только ваш текст и номер аккаунта. Переведённый текст не передаётся.',
        loginPrompt: 'Войдите, чтобы отправить отзыв.',
        login: 'Войти',
        inputLabel: 'Текст отзыва',
        categories: ['Ошибка', 'Неудобство', 'Предложение функции', 'Другое'],
        placeholder: 'Что вы хотите нам сообщить?',
        remaining: (n: number) => `Осталось символов: ${n}`,
        send: 'Отправить',
        success: 'Спасибо, мы получили ваш отзыв.',
        daily: 'Сегодня больше отправить нельзя. Попробуйте снова завтра.',
        failed: 'Сейчас отправить не получается. Попробуйте ещё раз чуть позже.',
    },
    ar: {
        interviewSettings: 'إعدادات المقابلة',
        settings: 'الإعدادات',
        title: 'إرسال رأي',
        notice: 'نرسل فقط النص الذي كتبته ورقم حسابك، ولا نرسل المحتوى المترجم.',
        loginPrompt: 'سجّل الدخول لإرسال رأيك.',
        login: 'تسجيل الدخول',
        inputLabel: 'نص الرأي',
        categories: ['خطأ', 'إزعاج', 'اقتراح ميزة', 'أخرى'],
        placeholder: 'ما الذي تريد إخبارنا به؟',
        remaining: (n: number) => `بقي ${n} حرفًا`,
        send: 'إرسال',
        success: 'شكرًا، لقد استلمنا رأيك.',
        daily: 'لا يمكنك الإرسال مرة أخرى اليوم. حاول مجددًا غدًا.',
        failed: 'تعذّر الإرسال الآن. حاول مجددًا بعد قليل.',
    },
} as const;

type BootOptions = {
    lang?: keyof typeof COPY;
    signedIn?: boolean;
    authMe?: (call: number) => { status: number; body: unknown };
    feedback?: (route: Route, body: any, call: number) => Promise<void> | void;
};

async function boot(page: Page, options: BootOptions = {}) {
    const lang = options.lang ?? 'ko';
    let authCalls = 0;
    const feedbackBodies: any[] = [];

    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
    await page.route('**/auth/me', (route) => {
        authCalls += 1;
        const answer = options.authMe
            ? options.authMe(authCalls)
            : options.signedIn === false
                ? { status: 401, body: { authenticated: false } }
                : { status: 200, body: { authenticated: true, user: member, isAdmin: false } };
        return route.fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify(answer.body) });
    });
    await page.route('**/auth/logout', (route) => route.fulfill({ status: 200, json: { ok: true } }));
    await page.route('**/live-token', (route) => route.fulfill({ status: 200, json: { token: 'stub-token' } }));
    await page.route('**/api/**', async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === '/api/feedback') {
            let body: any = null;
            try { body = JSON.parse(route.request().postData() || '{}'); } catch { /* invalid body */ }
            feedbackBodies.push(body);
            if (options.feedback) return options.feedback(route, body, feedbackBodies.length);
            return route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
        }
        return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
    });
    await page.addInitScript((code) => localStorage.setItem('global_class_ui_lang', code), lang);
    await page.goto('/?mode=interview', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('header')).toBeVisible();
    if (options.signedIn !== false && !options.authMe) await expect(page.getByTestId('profile-toggle')).toBeVisible();
    return { feedbackBodies, authCalls: () => authCalls };
}

async function openSettings(page: Page, lang: keyof typeof COPY, signedIn = true) {
    const copy = COPY[lang];
    const direct = page.getByRole('button', { name: copy.interviewSettings, exact: true });
    if (signedIn) {
        await expect(page.getByTestId('profile-toggle')).toBeVisible();
        if (await direct.isVisible().catch(() => false)) {
            await direct.click();
        } else {
            await page.getByTestId('profile-toggle').click();
            await page.getByTestId('profile-menu').getByRole('button', { name: copy.settings, exact: true }).click();
        }
    } else {
        await direct.click();
    }
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const section = dialog.getByTestId('feedback-section');
    await section.scrollIntoViewIfNeeded();
    return { dialog, section };
}

test('로그인 전에는 로그인 안내와 기존 로그인 단추가 보인다', async ({ page }) => {
    const { authCalls } = await boot(page, { signedIn: false });
    let loginRequest = '';
    await page.route('**/auth/login**', (route) => {
        loginRequest = route.request().url();
        return route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>login</body></html>' });
    });
    const { section } = await openSettings(page, 'ko', false);
    await expect(section.getByText(COPY.ko.loginPrompt, { exact: true })).toBeVisible();
    const login = section.getByTestId('feedback-login');
    await expect(login).toHaveText(COPY.ko.login);
    await expect(section.locator('#feedback-body')).toHaveCount(0);
    expect(authCalls()).toBe(1);

    await login.click();
    await expect.poll(() => loginRequest).toContain('/auth/login?next=');
});

test('로그인한 사람은 종류·글칸·남은 글자·안내를 보고 보낸다', async ({ page }) => {
    const { feedbackBodies } = await boot(page, { signedIn: true });
    const { section } = await openSettings(page, 'ko');

    await expect(section.getByText(COPY.ko.title, { exact: true })).toBeVisible();
    await expect(section.getByText(COPY.ko.notice, { exact: true })).toBeVisible();
    for (const label of COPY.ko.categories) {
        await expect(section.getByRole('button', { name: label, exact: true })).toBeVisible();
    }
    await expect(section.getByRole('button', { name: '불편', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(section.getByRole('button', { name: '오류', exact: true })).toHaveAttribute('aria-pressed', 'false');

    const textarea = section.locator('#feedback-body');
    await expect(textarea).toHaveAttribute('maxlength', '2000');
    await expect(textarea).toHaveAttribute('placeholder', COPY.ko.placeholder);
    await expect(section.getByTestId('feedback-remaining')).toHaveText('2000자 남음');
    const submit = section.getByTestId('feedback-submit');
    await expect(submit).toHaveText(COPY.ko.send);
    await expect(submit).toBeDisabled();

    await textarea.fill('  번역이 가끔 멈춥니다.  ');
    await expect(section.getByTestId('feedback-remaining')).toHaveText(`${2000 - '  번역이 가끔 멈춥니다.  '.length}자 남음`);
    await expect(submit).toBeEnabled();

    await textarea.fill('x'.repeat(2000));
    await expect(section.getByTestId('feedback-remaining')).toHaveText('0자 남음');
    await expect(submit).toBeEnabled();

    await textarea.fill('  번역이 가끔 멈춥니다.  ');
    await section.getByRole('button', { name: '기능 제안', exact: true }).click();
    await expect(section.getByRole('button', { name: '기능 제안', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(section.getByRole('button', { name: '불편', exact: true })).toHaveAttribute('aria-pressed', 'false');

    await submit.click();
    await expect(section.getByRole('status')).toHaveText(COPY.ko.success);
    await expect(textarea).toHaveValue('');
    await expect(section.getByTestId('feedback-remaining')).toHaveText('2000자 남음');
    await expect(submit).toBeDisabled();
    expect(feedbackBodies).toEqual([{ category: 'feature', body: '번역이 가끔 멈춥니다.' }]);
});

test.describe('실패해도 글을 지우지 않는다', () => {
    test('429는 오늘 한도 안내를 보여 준다', async ({ page }) => {
        const { feedbackBodies } = await boot(page, {
            signedIn: true,
            feedback: (route) => route.fulfill({ status: 429, json: { code: 'feedback_daily_limit', error: 'limit' } }),
        });
        const { section } = await openSettings(page, 'ko');
        const textarea = section.locator('#feedback-body');
        await textarea.fill('지워지지 않을 글 429');
        await section.getByTestId('feedback-submit').click();
        await expect(section.getByRole('alert')).toHaveText(COPY.ko.daily);
        await expect(textarea).toHaveValue('지워지지 않을 글 429');
        expect(feedbackBodies).toHaveLength(1);
    });

    test('503은 잠시 뒤 다시 시도 안내를 보여 준다', async ({ page }) => {
        const { feedbackBodies } = await boot(page, {
            signedIn: true,
            feedback: (route) => route.fulfill({ status: 503, json: { code: 'feedback_unavailable', error: 'off' } }),
        });
        const { section } = await openSettings(page, 'ko');
        const textarea = section.locator('#feedback-body');
        await textarea.fill('지워지지 않을 글 503');
        await section.getByTestId('feedback-submit').click();
        await expect(section.getByRole('alert')).toHaveText(COPY.ko.failed);
        await expect(textarea).toHaveValue('지워지지 않을 글 503');
        expect(feedbackBodies).toHaveLength(1);
    });
});

test('401이면 로그인을 한 번 새로 확인하고 한 번만 다시 보낸다', async ({ page }) => {
    const { feedbackBodies, authCalls } = await boot(page, {
        signedIn: true,
        feedback: (route, _body, call) => route.fulfill(call === 1
            ? { status: 401, json: { code: 'login_required', error: 'login' } }
            : { status: 202, json: { ok: true } }),
    });
    const { section } = await openSettings(page, 'ko');
    const textarea = section.locator('#feedback-body');
    await textarea.fill('한 번만 다시 보낼 글');
    await section.getByTestId('feedback-submit').click();
    await expect(section.getByRole('status')).toHaveText(COPY.ko.success);
    expect(feedbackBodies).toEqual([
        { category: 'inconvenient', body: '한 번만 다시 보낼 글' },
        { category: 'inconvenient', body: '한 번만 다시 보낼 글' },
    ]);
    expect(authCalls()).toBe(2); // initial load + one fresh login check
    await expect(textarea).toHaveValue('');
});

test('그래도 401이면 두 번에서 멈추고 로그인 안내를 보인다', async ({ page }) => {
    const { feedbackBodies, authCalls } = await boot(page, {
        signedIn: true,
        feedback: (route) => route.fulfill({ status: 401, json: { code: 'login_required', error: 'login' } }),
    });
    const { section } = await openSettings(page, 'ko');
    const textarea = section.locator('#feedback-body');
    await textarea.fill('로그인이 풀린 글');
    await section.getByTestId('feedback-submit').click();
    await expect(section.getByTestId('feedback-login-required')).toBeVisible();
    await expect(section.getByTestId('feedback-login-required')).toContainText(COPY.ko.loginPrompt);
    await expect(section.getByTestId('feedback-login')).toBeVisible();
    await expect(textarea).toHaveValue('로그인이 풀린 글');
    expect(feedbackBodies).toHaveLength(2);
    expect(authCalls()).toBe(2);
    await page.waitForTimeout(300);
    expect(feedbackBodies).toHaveLength(2);
});

test('401 뒤 다시 확인한 결과도 로그인 전이면 다시 보내지 않는다', async ({ page }) => {
    const { feedbackBodies, authCalls } = await boot(page, {
        authMe: (call) => call === 1
            ? { status: 200, body: { authenticated: true, user: member, isAdmin: false } }
            : { status: 401, body: { authenticated: false } },
        feedback: (route) => route.fulfill({ status: 401, json: { code: 'login_required', error: 'login' } }),
    });
    const { section } = await openSettings(page, 'ko');
    const textarea = section.locator('#feedback-body');
    await textarea.fill('로그인 전으로 돌아간 글');
    await section.getByTestId('feedback-submit').click();
    await expect(section.getByTestId('feedback-login-required')).toBeVisible();
    await expect(textarea).toHaveValue('로그인 전으로 돌아간 글');
    expect(feedbackBodies).toHaveLength(1);
    expect(authCalls()).toBe(2);
});

test('보내는 동안 단추를 잠가 두 번 보내지 않는다', async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { feedbackBodies } = await boot(page, {
        signedIn: true,
        feedback: async (route) => {
            await gate;
            return route.fulfill({ status: 202, json: { ok: true } });
        },
    });
    const { section } = await openSettings(page, 'ko');
    await section.locator('#feedback-body').fill('두 번 누르기 시험');
    const submit = section.getByTestId('feedback-submit');
    await page.evaluate(() => {
        const button = document.querySelector('[data-testid="feedback-submit"]') as HTMLButtonElement | null;
        button?.click();
        button?.click();
    });
    await expect.poll(() => feedbackBodies.length).toBe(1);
    await expect(submit).toBeDisabled();
    await page.waitForTimeout(200);
    expect(feedbackBodies).toHaveLength(1);
    release();
    await expect(section.getByRole('status')).toHaveText(COPY.ko.success);
    expect(feedbackBodies).toHaveLength(1);
    expect(feedbackBodies[0]).toEqual({ category: 'inconvenient', body: '두 번 누르기 시험' });
});

for (const lang of ['ko', 'en', 'ru', 'ar'] as const) {
    test(`${lang}: 폭 360과 1024에서 의견 보내기 칸이 번역된 말로 보이고 넘치지 않는다`, async ({ page }) => {
        const copy = COPY[lang];
        await page.setViewportSize({ width: 360, height: 800 });
        await boot(page, { lang, signedIn: true });
        const { section } = await openSettings(page, lang, true);

        for (const width of [360, 1024]) {
            await page.setViewportSize({ width, height: 800 });
            await section.scrollIntoViewIfNeeded();
            await page.waitForTimeout(100);
            await expect(section.getByText(copy.title, { exact: true })).toBeVisible();
            await expect(section.getByText(copy.notice, { exact: true })).toBeVisible();
            for (const label of copy.categories) {
                await expect(section.getByRole('button', { name: label, exact: true })).toBeVisible();
            }
            await expect(section.locator('#feedback-body')).toHaveAttribute('placeholder', copy.placeholder);
            await expect(section.getByTestId('feedback-remaining')).toHaveText(copy.remaining(2000));
            const submit = section.getByTestId('feedback-submit');
            await expect(submit).toHaveText(copy.send);
            if (lang !== 'ko') {
                const text = await section.innerText();
                expect(text, `${lang} Korean leftover`).not.toMatch(/[가-힣]/);
            }
            await section.scrollIntoViewIfNeeded();
            const metrics = await section.evaluate((element) => ({
                overflow: element.scrollWidth - element.clientWidth,
                clippedText: Array.from(element.querySelectorAll('p, label, button, div, span'))
                    .some((node) => (node as HTMLElement).clientWidth > 0 && node.scrollWidth > node.clientWidth + 1),
                controls: Array.from(element.querySelectorAll('button, textarea')).map((node) => {
                    const rect = node.getBoundingClientRect();
                    return { width: rect.width, height: rect.height };
                }),
            }));
            expect(metrics.overflow, `${lang} ${width} overflow`).toBeLessThanOrEqual(1);
            expect(metrics.clippedText, `${lang} ${width} clipped text`).toBe(false);
            for (const control of metrics.controls) {
                expect(control.height, `${lang} ${width} control height`).toBeGreaterThanOrEqual(44);
                expect(control.width, `${lang} ${width} control width`).toBeGreaterThanOrEqual(44);
            }
        }
    });
}
