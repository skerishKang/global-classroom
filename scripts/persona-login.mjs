// Persona (test member) sign-in for a browser session file.
//
//   node scripts/persona-login.mjs --key-file <file> --origin <origin> --out <session.json>
//
// The key is read from a file and posted once. Neither the key nor the cookie
// value is printed: success prints the expiry time only, failure prints a code.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ORIGINS = new Set([
  'https://classroom.padiem.net',
  'https://global-classroom-8ff.pages.dev',
]);
const REPO = path.resolve(import.meta.dirname, '..');

function fail(code) {
  console.error(`code=${code}`);
  process.exit(1);
}

function option(args, name) {
  const index = args.indexOf(name);
  if (index < 0 || index + 1 >= args.length) return null;
  return args[index + 1];
}

function insideRepo(target) {
  const resolved = path.resolve(target);
  return resolved === REPO || resolved.startsWith(REPO + path.sep);
}

const args = process.argv.slice(2);
const keyFile = option(args, '--key-file');
const origin = option(args, '--origin');
const out = option(args, '--out');
if (!keyFile || !origin || !out) {
  console.error('usage: node scripts/persona-login.mjs --key-file <file> --origin <origin> --out <session.json>');
  process.exit(2);
}
if (!ORIGINS.has(origin)) fail('origin_not_allowed');
if (insideRepo(keyFile) || insideRepo(out)) fail('path_inside_repository');
if (!existsSync(keyFile)) fail('key_file_missing');

let key = '';
try {
  key = readFileSync(keyFile, 'utf8').trim();
} catch {
  fail('key_file_unreadable');
}
if (!key) fail('key_file_empty');

let response;
try {
  response = await fetch(`${origin}/api/auth/persona-key`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key }),
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });
} catch {
  fail('network_error');
}

if (response.status >= 300 && response.status < 400) fail('unexpected_redirect');
let body = null;
try { body = await response.json(); } catch { /* code falls back to the status */ }
if (response.status !== 200) {
  const code = body && typeof body.code === 'string' ? body.code : `http_${response.status}`;
  fail(code);
}

const cookies = typeof response.headers.getSetCookie === 'function'
  ? response.headers.getSetCookie()
  : [response.headers.get('set-cookie')].filter(Boolean);
const sessionCookie = cookies.find((line) => line.startsWith('gc_session='));
if (!sessionCookie) fail('session_cookie_missing');
const value = sessionCookie.slice('gc_session='.length).split(';')[0];
const maxAge = Number((sessionCookie.match(/Max-Age=(\d+)/i) || [])[1] || 7 * 24 * 60 * 60);
const expires = Math.floor(Date.now() / 1000) + maxAge;

const state = {
  cookies: [{
    name: 'gc_session',
    value,
    domain: new URL(origin).hostname,
    path: '/',
    expires,
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
  }],
  origins: [],
};
mkdirSync(path.dirname(path.resolve(out)), { recursive: true, mode: 0o700 });
writeFileSync(out, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 });

console.log(`expires=${new Date(expires * 1000).toISOString()}`);
