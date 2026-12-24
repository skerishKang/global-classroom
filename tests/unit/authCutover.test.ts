import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Source-level guards for the Firebase -> PADIEM sign-in cutover: once removed,
// these must not creep back in.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8');

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(path.join(root, dir))) {
    const relative = path.posix.join(dir, name);
    if (statSync(path.join(root, relative)).isDirectory()) out.push(...sources(relative));
    else if (/\.(ts|tsx|mts)$/.test(name)) out.push(relative);
  }
  return out;
}
const appSources = ['App.tsx', 'index.tsx', 'constants.ts', 'types.ts', 'vite-env.d.ts', ...['components', 'hooks', 'utils', 'netlify', 'functions'].flatMap(sources)];

describe('Firebase sign-in is gone', () => {
  it('no source imports Firebase Auth or calls its sign-in functions', () => {
    for (const file of appSources) {
      const text = read(file);
      expect(text, file).not.toMatch(/firebase\/auth/);
      expect(text, file).not.toMatch(/signInAnonymously|signInWithEmailAndPassword|createUserWithEmailAndPassword|onAuthStateChanged|\bgetAuth\b/);
      expect(text, file).not.toMatch(/getUserProfile|saveUserProfile/);
    }
  });

  it('Firebase is imported only by the live-sharing Firestore code', () => {
    const importers = appSources.filter((file) => /from ['"]firebase\//.test(read(file)) || /from ['"][^'"]*utils\/firebase['"]|from ['"]\.\/firebase['"]|from ['"]\.\.\/utils\/firebase['"]/.test(read(file)));
    expect(importers.sort()).toEqual(['hooks/useLiveSharing.ts', 'utils/firebase.ts', 'utils/liveSharingRoom.ts']);
  });

  it('the login window has no guest, e-mail/password or Google sign-in', () => {
    const modal = read('components/LoginModal.tsx');
    expect(modal).not.toMatch(/type="password"|type="email"|handleEmail|loginGuest|handleLoginSelection\('guest'\)/);
    const hook = read('hooks/useAuth.ts');
    expect(hook).not.toMatch(/signInAsGuest|handleEmailLogin|handleEmailSignUp|isAnonymous/);
  });

  it('a Google profile is never used as the signed-in user', () => {
    const hook = read('hooks/useAuth.ts');
    expect(hook).not.toMatch(/googleapis\.com\/oauth2\/v3\/userinfo/);
    expect(hook).not.toMatch(/providerId: 'google\.com'/);
    expect(hook).toContain('GOOGLE_TOKEN_OWNER_STORAGE_KEY'); // the Drive token is bound to the PADIEM member
  });
});

describe('administrator status comes from the server', () => {
  it('has no client-side administrator email', () => {
    for (const file of appSources) {
      expect(read(file), file).not.toMatch(/VITE_ADMIN_EMAIL|ADMIN_EMAIL/);
    }
  });

  it('isAdmin is read from the server answer only', () => {
    const hook = read('hooks/useAuth.ts');
    expect(hook).toMatch(/const isAdmin = user\?\.isAdmin === true;/);
    expect(read('functions/_auth/handler.ts')).toContain('isAdmin: isAdminSub(deps.env, data.sub)');
  });
});
