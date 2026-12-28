// aiFetch renews an expired login once for 401 login_required answers.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { aiFetch, LoginCheckFailedError, resetAiFetchStateForTests } from '../../utils/aiFetch';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json' },
});

let calls: Array<{ url: string; init: any }> = [];
let authMeCalls = 0;

function installFetch(handler: (url: string, init: any) => Response | Promise<Response>) {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: any, init: any) => {
    const u = String(url);
    if (u === '/auth/me') { authMeCalls += 1; }
    calls.push({ url: u, init });
    return handler(u, init);
  }));
}

const signedIn = { status: 200, body: { authenticated: true, isAdmin: false, user: { ref: '0123456789ab', name: 'M', picture: '', email: '', emailVerified: false, accountId: 'sub_a' } } };

beforeEach(() => {
  calls = [];
  authMeCalls = 0;
  resetAiFetchStateForTests();
  vi.useRealTimers();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('aiFetch login renewal', () => {
  test('a 401 login_required refreshes the login and repeats the request once', async () => {
    let first = true;
    installFetch((url) => {
      if (url === '/auth/me') return json(signedIn.body, 200);
      if (first) { first = false; return json({ error: 'login', code: 'login_required' }, 401); }
      return json({ translated: 'ok' });
    });
    const response = await aiFetch('/api/translate', { method: 'POST', body: '{}' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ translated: 'ok' });
    expect(calls.filter((c) => c.url === '/auth/me')).toHaveLength(1);
    expect(calls.filter((c) => c.url === '/api/translate')).toHaveLength(2);
  });

  test('four requests refused at once share one /auth/me call', async () => {
    installFetch((url) => {
      if (url === '/auth/me') return json(signedIn.body, 200);
      return json({ error: 'login', code: 'login_required' }, 401);
    });
    const results = await Promise.all([
      aiFetch('/api/translate', { method: 'POST', body: '{}' }),
      aiFetch('/api/tts', { method: 'POST', body: '{}' }),
      aiFetch('/api/vision', { method: 'POST', body: '{}' }),
      aiFetch('/api/summarize', { method: 'POST', body: '{}' }),
    ]);
    expect(authMeCalls).toBe(1);
    expect(results.every((r) => r.status === 401)).toBe(true);
  });

  test('a repeated 401 after the renewal is returned and not tried again', async () => {
    installFetch((url) => {
      if (url === '/auth/me') return json(signedIn.body, 200);
      return json({ error: 'login', code: 'login_required' }, 401);
    });
    const response = await aiFetch('/api/translate', { method: 'POST', body: '{}' });
    expect(response.status).toBe(401);
    expect((await response.json()).code).toBe('login_required');
    expect(calls.filter((c) => c.url === '/api/translate')).toHaveLength(2);
  });

  test('signed out returns the original 401 login_required', async () => {
    installFetch((url) => {
      if (url === '/auth/me') return json({ authenticated: false }, 401);
      return json({ error: 'login', code: 'login_required' }, 401);
    });
    const response = await aiFetch('/api/translate', { method: 'POST', body: '{}' });
    expect(response.status).toBe(401);
    expect(calls.filter((c) => c.url === '/api/translate')).toHaveLength(1);
  });

  test('an unavailable login check throws a connection error', async () => {
    installFetch((url) => {
      if (url === '/auth/me') return json({ authenticated: false, error: 'auth_unavailable' }, 503);
      return json({ error: 'login', code: 'login_required' }, 401);
    });
    await expect(aiFetch('/api/translate', { method: 'POST', body: '{}' })).rejects.toBeInstanceOf(LoginCheckFailedError);
    expect(calls.filter((c) => c.url === '/api/translate')).toHaveLength(1);
  });

  test('other statuses and other codes are untouched', async () => {
    for (const [status, code] of [[401, 'user_key_rejected'], [403, 'own_key_required'], [403, 'member_check_failed'], [429, 'rate_limited'], [500, 'boom']] as const) {
      resetAiFetchStateForTests();
      installFetch((url) => {
        if (url === '/auth/me') return json(signedIn.body, 200);
        return json({ error: 'x', code }, status);
      });
      const response = await aiFetch('/api/translate', { method: 'POST', body: '{}' });
      expect(response.status, `${status} ${code}`).toBe(status);
      expect(authMeCalls, `${status} ${code}`).toBe(0);
      expect(calls.filter((c) => c.url === '/api/translate')).toHaveLength(1);
    }
  });

  test('a cancelled request is not repeated', async () => {
    const controller = new AbortController();
    installFetch((url) => {
      if (url === '/auth/me') return json(signedIn.body, 200);
      controller.abort();
      return json({ error: 'login', code: 'login_required' }, 401);
    });
    const response = await aiFetch('/api/translate', { method: 'POST', body: '{}', signal: controller.signal });
    expect(response.status).toBe(401);
    expect(calls.filter((c) => c.url === '/api/translate')).toHaveLength(1);
  });

  test('a form upload is sent again with the same data', async () => {
    let count = 0;
    installFetch((url, init) => {
      if (url === '/auth/me') return json(signedIn.body, 200);
      count += 1;
      expect(init.body).toBeInstanceOf(FormData);
      if (count === 1) return json({ error: 'login', code: 'login_required' }, 401);
      return json({ text: 'ok' });
    });
    const form = new FormData();
    form.append('audio', new Blob(['x'], { type: 'audio/mpeg' }), 'a.mp3');
    const response = await aiFetch('/api/transcribe-file', { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(count).toBe(2);
  });
});
