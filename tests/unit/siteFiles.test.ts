import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { TRANSLATIONS } from '../../constants';

const ROOT = path.resolve(import.meta.dirname, '../..');
const bytes = (name: string) => readFileSync(path.join(ROOT, 'public', name));

/** Image sizes read from the file itself, so a renamed JPEG or a wrong size fails. */
function icoSizes(file: Buffer): string[] {
  expect(file.readUInt16LE(0)).toBe(0);
  expect(file.readUInt16LE(2)).toBe(1);
  return Array.from({ length: file.readUInt16LE(4) }, (_, i) =>
    `${file[6 + i * 16] || 256}x${file[7 + i * 16] || 256}`);
}
function pngSize(file: Buffer): string {
  expect(file.subarray(1, 4).toString()).toBe('PNG');
  return `${file.readUInt32BE(16)}x${file.readUInt32BE(20)}`;
}

describe('icons', () => {
  const manifest = JSON.parse(bytes('manifest.json').toString());

  test('every manifest icon exists with the declared type and size', () => {
    for (const icon of manifest.icons) {
      const file = bytes(icon.src);
      if (icon.type === 'image/x-icon') expect(icoSizes(file).sort()).toEqual(icon.sizes.split(' ').sort());
      else expect(pngSize(file)).toBe(icon.sizes);
    }
  });

  test('the page links the favicon', () => {
    expect(readFileSync(path.join(ROOT, 'index.html'), 'utf8')).toContain('<link rel="icon" href="/favicon.ico"');
  });
});

describe('quick guide', () => {
  test('no language says that Google login is the way in', () => {
    for (const t of Object.values(TRANSLATIONS)) {
      expect(t.guideDrive).toContain('Google');
      expect(t.guideDrive).toContain('Drive');
      expect(t.guideDrive).not.toMatch(/Google ?(login|로그인|ログイン|登录)|登录 Google|đăng nhập Google/i);
    }
  });
});

describe('Cloudflare Pages security headers', () => {
  const headers = readFileSync(path.join(ROOT, 'deploy/cloudflare-pages/_headers'), 'utf8').replace(/\r/g, '');
  const all = headers.split('/assets/*')[0];

  test('framing, HTTPS and device access are restricted on every page', () => {
    expect(all).toContain('  X-Frame-Options: DENY\n');
    expect(all).toMatch(/ {2}Strict-Transport-Security: max-age=31536000\n/);
    const policy = all.match(/ {2}Permissions-Policy: (.*)\n/)![1];
    for (const own of ['microphone', 'camera', 'display-capture']) expect(policy).toContain(`${own}=(self)`);
    for (const off of ['geolocation', 'payment', 'usb']) expect(policy).toContain(`${off}=()`);
  });
});
