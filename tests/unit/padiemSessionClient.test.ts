import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  currentNext,
  fetchPadiemUser,
  padiemLoginUrl,
  padiemLogout,
  readLoginError,
  toAppUser,
} from '../../utils/padiemSession';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (relative: string) => readFileSync(path.resolve(here, '../..', relative), 'utf8');

const signedIn = { authenticated: true, user: { ref: 'abcdef012345', name: 'Kim', picture: 'https://img.example/p.png', email: 'k@example.test', emailVerified: true } };
const reply = (status: number, body: unknown) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

describe('browser PADIEM session client', () => {
  it('reads the signed-in member from /auth/me with same-origin credentials and no cache', async () => {
    const fetcher = vi.fn(reply(200, signedIn));
    const result = await fetchPadiemUser(fetcher as any);
    expect(result).toEqual({ status: 'signed-in', user: signedIn.user });
    expect(fetcher).toHaveBeenCalledWith('/auth/me', expect.objectContaining({ credentials: 'same-origin', cache: 'no-store', method: 'GET' }));
  });

  it('treats 401, HTML (dev server fallback) and malformed answers as signed out', async () => {
    expect(await fetchPadiemUser(reply(401, { authenticated: false }) as any)).toEqual({ status: 'signed-out' });
    expect(await fetchPadiemUser(reply(200, '<!doctype html><html></html>') as any)).toEqual({ status: 'signed-out' });
    expect(await fetchPadiemUser(reply(200, { authenticated: true, user: { ref: 'not-a-ref' } }) as any)).toEqual({ status: 'signed-out' });
  });

  it('reports a temporary outage separately from signed out', async () => {
    expect(await fetchPadiemUser(reply(503, { authenticated: false, error: 'auth_unavailable' }) as any)).toEqual({ status: 'unavailable' });
    expect(await fetchPadiemUser((async () => { throw new TypeError('offline'); }) as any)).toEqual({ status: 'unavailable' });
  });

  it('retries once when the server says another tab just rotated the session', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ authenticated: false, retry: true }), { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(signedIn), { status: 200 }));
    const result = await fetchPadiemUser(fetcher as any, 1);
    expect(result.status).toBe('signed-in');
    expect(fetcher).toHaveBeenCalledTimes(2);

    const stuck = vi.fn(async () => new Response(JSON.stringify({ authenticated: false, retry: true }), { status: 401 }));
    expect(await fetchPadiemUser(stuck as any, 1)).toEqual({ status: 'signed-out' });
    expect(stuck).toHaveBeenCalledTimes(2); // never loops
  });

  it('shares one request between concurrent callers', async () => {
    const fetcher = vi.fn(reply(200, signedIn));
    await Promise.all([fetchPadiemUser(fetcher as any), fetchPadiemUser(fetcher as any), fetchPadiemUser(fetcher as any)]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('drops a non-https picture and clips long fields', async () => {
    const body = { authenticated: true, user: { ...signedIn.user, picture: 'http://insecure.example/p.png', name: 'n'.repeat(300) } };
    const result: any = await fetchPadiemUser(reply(200, body) as any);
    expect(result.user.picture).toBe('');
    expect(result.user.name).toHaveLength(80);
  });

  it('signs out through POST /auth/logout and never throws', async () => {
    const fetcher = vi.fn(reply(200, { ok: true }));
    expect(await padiemLogout(fetcher as any)).toBe(true);
    expect(fetcher).toHaveBeenCalledWith('/auth/logout', expect.objectContaining({ method: 'POST', credentials: 'same-origin' }));
    expect(await padiemLogout((async () => { throw new Error('x'); }) as any)).toBe(false);
  });

  it('builds the login link from the current page using only known return targets', () => {
    expect(currentNext({ pathname: '/', search: '' })).toBe('/');
    expect(currentNext({ pathname: '/interview', search: '' })).toBe('/interview');
    expect(currentNext({ pathname: '/transcribe', search: '' })).toBe('/transcribe');
    expect(currentNext({ pathname: '/', search: '?mode=interview' })).toBe('/?mode=interview');
    expect(currentNext({ pathname: '/anything', search: '?next=https://evil.example' })).toBe('/');
    expect(padiemLoginUrl('/?mode=interview')).toBe('/auth/login?next=%2F%3Fmode%3Dinterview');
  });

  it('accepts only the three known login error codes from the URL', () => {
    expect(readLoginError('?login_error=denied')).toBe('denied');
    expect(readLoginError('?x=1&login_error=invalid_state')).toBe('invalid_state');
    expect(readLoginError('?login_error=unavailable')).toBe('unavailable');
    expect(readLoginError('?login_error=<script>')).toBe('');
    expect(readLoginError('')).toBe('');
  });

  it('maps to the user shape the app already reads, without an account subject', () => {
    const user = toAppUser(signedIn.user);
    expect(user).toEqual({ uid: 'abcdef012345', displayName: 'Kim', email: 'k@example.test', photoURL: 'https://img.example/p.png', isAnonymous: false, providerId: 'padiem' });
  });
});

describe('sign-in wiring', () => {
  it('offers PADIEM sign-in first and starts it through the server route', () => {
    const modal = read('components/LoginModal.tsx');
    expect(modal).toContain("handleLoginSelection('padiem')");
    expect(modal.indexOf("handleLoginSelection('padiem')")).toBeLessThan(modal.indexOf("handleLoginSelection('google')"));
    const hook = read('hooks/useAuth.ts');
    expect(hook).toContain('padiemLoginUrl()');
    expect(hook).toContain('fetchPadiemUser');
  });

  it('keeps the PADIEM user when Firebase reports its own state later', () => {
    expect(read('hooks/useAuth.ts')).toMatch(/prev\?\.providerId === PADIEM_PROVIDER_ID\) return prev/);
  });

  it('has every sign-in string in every UI language', () => {
    const source = read('constants.ts');
    for (const key of ['loginPadiem', 'loginPadiemDesc', 'loginErrorInvalidState', 'loginErrorDenied', 'loginErrorUnavailable']) {
      expect(source.match(new RegExp(`^    ${key}:`, 'gm'))).toHaveLength(9);
    }
  });
});
