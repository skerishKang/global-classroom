import { TRANSLATIONS } from '../../constants';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  currentNext,
  fetchPadiemUser,
  googleTokenBelongsTo,
  padiemLoginUrl,
  padiemLogout,
  readLoginError,
  toAppUser,
} from '../../utils/padiemSession';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (relative: string) => readFileSync(path.resolve(here, '../..', relative), 'utf8');

const memberFields = { ref: 'abcdef012345', name: 'Kim', picture: 'https://img.example/p.png', email: 'k@example.test', emailVerified: true, accountId: 'sub_testaccount1' };
const signedIn = { authenticated: true, user: memberFields };
const reply = (status: number, body: unknown) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

describe('browser PADIEM session client', () => {
  it('reads the signed-in member from /auth/me with same-origin credentials and no cache', async () => {
    const fetcher = vi.fn(reply(200, signedIn));
    const result = await fetchPadiemUser(fetcher as any);
    expect(result).toEqual({ status: 'signed-in', user: { ...memberFields, isAdmin: false } });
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

  it('maps to the user shape the app already reads, with the hashed ref as uid', () => {
    const user = toAppUser({ ...memberFields, isAdmin: false });
    expect(user).toEqual({ uid: 'abcdef012345', displayName: 'Kim', email: 'k@example.test', photoURL: 'https://img.example/p.png', isAnonymous: false, providerId: 'padiem', accountId: 'sub_testaccount1', isAdmin: false });
  });

  it('accepts only a well-formed account number', async () => {
    const accountIdOf = async (value: unknown) =>
      ((await fetchPadiemUser(reply(200, { authenticated: true, user: { ...memberFields, accountId: value } }) as any)) as any).user.accountId;
    expect(await accountIdOf('sub_abc-1')).toBe('sub_abc-1');
    for (const bad of [undefined, 5, 'k@example.test', 'sub_', '<b>sub_a</b>']) expect(await accountIdOf(bad)).toBe('');
  });

  it('takes administrator status only from the server answer, and only a literal true', async () => {
    const asAdmin = async (value: unknown) =>
      ((await fetchPadiemUser(reply(200, { authenticated: true, user: memberFields, isAdmin: value }) as any)) as any).user.isAdmin;
    expect(await asAdmin(true)).toBe(true);
    for (const notTrue of [false, 'true', 1, 'admin', null, undefined, {}]) expect(await asAdmin(notTrue)).toBe(false);
  });

  it('keeps a Google token only for the member who connected it', () => {
    expect(googleTokenBelongsTo('abcdef012345', 'abcdef012345')).toBe(true);
    expect(googleTokenBelongsTo('abcdef012345', 'ffffffffffff')).toBe(false); // the next person on a shared computer
    expect(googleTokenBelongsTo(null, 'abcdef012345')).toBe(false);          // token without an owner
    expect(googleTokenBelongsTo('abcdef012345', null)).toBe(false);          // nobody signed in
    expect(googleTokenBelongsTo(null, null)).toBe(false);
  });
});

describe('sign-in wiring', () => {
  it('signs in with PADIEM through the server route; Google is offered only to a signed-in member', () => {
    const modal = read('components/LoginModal.tsx');
    expect(modal).toMatch(/\{user \? \(/); // the Google connector is inside the signed-in branch
    expect(modal.indexOf('onClick={connectGoogle}')).toBeLessThan(modal.indexOf('onClick={startLogin}'));
    expect(modal).toContain('if (!isOpen || (!user && !authNoticeCode)) return null;'); // no chooser window
    const hook = read('hooks/useAuth.ts');
    expect(hook).toContain('padiemLoginUrl()');
    expect(hook).toContain('fetchPadiemUser');
    expect(hook).toMatch(/if \(!user\) return;/); // Google connect without a member does nothing
  });

  it('has every sign-in string in every UI language, and no leftover guest strings', () => {
    const maps = Object.values(TRANSLATIONS);
    expect(maps).toHaveLength(16);
    for (const key of ['loginRetry', 'loginErrorInvalidState', 'loginErrorDenied', 'loginErrorUnavailable', 'loginModalTitle', 'loginGoogle', 'loginGoogleDesc']) {
      for (const map of maps) {
        expect(Object.hasOwn(map, key), key).toBe(true);
        expect(map[key as keyof typeof map], key).toMatch(/\S/);
      }
    }
    for (const map of maps) expect(map).not.toHaveProperty('loginGuest');
    expect(read('constants.ts')).not.toMatch(/loginGuest/);
    expect(read('types.ts')).not.toMatch(/loginGuest/);
  });
});
