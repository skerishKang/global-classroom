// Production build for Cloudflare Pages: the normal build plus the Pages-only parts.
//
// Both parts are kept away from `npm run build`, which is what Netlify runs:
// - the OAuth client below only accepts the Pages addresses;
// - Netlify also reads _headers and _redirects from its publish folder, and
//   applies _redirects before netlify.toml, so those files stay out of public/.
import { execSync } from 'node:child_process';
import { cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Public by design: an OAuth client ID is sent to every browser. There is no client secret.
const GOOGLE_CLIENT_ID = '507400805597-2k3ain93p0o088dm1ou2va5pal2u6cc6.apps.googleusercontent.com';

execSync('npm run build', {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, VITE_GOOGLE_CLIENT_ID: GOOGLE_CLIENT_ID },
});
await cp(path.join(root, 'deploy', 'cloudflare-pages'), path.join(root, 'dist'), { recursive: true });
console.log('Cloudflare Pages files added to dist');
