// Adds the Cloudflare Pages files to dist after a normal build.
//
// They are kept out of public/ on purpose: Netlify also reads _headers and
// _redirects from its publish folder, and applies _redirects before netlify.toml.
import { cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await cp(path.join(root, 'deploy', 'cloudflare-pages'), path.join(root, 'dist'), { recursive: true });
console.log('Cloudflare Pages files added to dist');
