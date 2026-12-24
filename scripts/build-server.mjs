// Bundles the API server and the shared function modules into one file, so the
// host needs only Node and dist-server/server.mjs.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outfile = path.resolve(process.argv[2] ?? path.join(root, 'dist-server', 'server.mjs'));

await build({
  absWorkingDir: root,
  entryPoints: ['server/index.ts'],
  outfile,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  // The trial counter's store: same code, local storage (see server/localBlobs.ts).
  alias: { '@netlify/blobs': './server/localBlobs.ts' },
  // Some dependencies are CommonJS and call require() for Node built-ins.
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  logLevel: 'warning',
});
console.log(`built ${path.relative(process.cwd(), outfile)}`);
