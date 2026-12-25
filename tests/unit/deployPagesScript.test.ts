// git, npm and wrangler are replaced by fakes: nothing here builds, deploys or uses the network.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { deploy, parseArgs, serverChanges, splitInputs, Stop } from '../../scripts/deploy-pages.mjs';

const NEW = 'a'.repeat(40);
const LIVE = 'b'.repeat(40);
const ACCOUNT = '0123456789abcdef'.repeat(2);
const OTHER = '0'.repeat(28) + '6932';
const page = (name: string) => `<script src="/assets/${name}.js"></script>`;
const lock = (version: string) => JSON.stringify({ packages: { 'node_modules/groq-sdk': { version } } });

interface World {
  dirty?: string; inMain?: boolean; account?: string; accounts?: Array<{ id: string; name: string }>;
  changed?: string[]; oldVersion?: string; served?: string;
}

function setup(world: World = {}) {
  const calls: string[] = [];
  const logs: string[] = [];
  const removed: string[] = [];
  let deployed = false;
  let cleanupFails = false;
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
  const item = (id: string, source: string, branch: string) =>
    ({ Id: id, Source: source.slice(0, 7), Branch: branch, Deployment: `https://${id}.test` });
  const run = (command: string, args: string[]) => {
    const line = [command, ...args].join(' ');
    calls.push(line);
    if (line.includes('status --porcelain')) return ok(world.dirty);
    if (line.includes('merge-base')) return { ...ok(), code: world.inMain === false ? 1 : 0 };
    if (line.includes('rev-parse')) return ok(line.includes(LIVE.slice(0, 7)) ? LIVE : NEW);
    if (line.includes('whoami')) return ok(JSON.stringify({ accounts: world.accounts ?? [{ id: ACCOUNT, name: 'Padiem' }, { id: OTHER, name: 'Padiem' }] }));
    if (line.includes('deployment list')) {
      if (line.includes('preview')) return ok(JSON.stringify([...(deployed ? [item('new-preview', NEW, 'auth-preview')] : []), item('x', LIVE, 'other'), item('old-preview', LIVE, 'auth-preview')]));
      return ok(JSON.stringify([...(deployed ? [item('new', NEW, 'main')] : []), item('old', LIVE, 'main')]));
    }
    if (line.includes('diff --name-only')) return ok((world.changed ?? ['App.tsx']).join('\n'));
    if (line.includes(`show ${LIVE}`)) return ok(lock(world.oldVersion ?? '1.0.0'));
    if (line.includes(`show ${NEW}`)) return ok(lock('1.0.0'));
    if (line.includes('pages deploy ')) deployed = true;
    return ok();
  };
  const fetcher = async (url: string) => {
    if (url.endsWith('/auth/me')) return Response.json({}, { status: 401 });
    if (url.includes('/api/')) return Response.json({}, { status: 404 });
    return new Response(page(url.includes('old') || !deployed ? 'old' : world.served ?? 'new'));
  };
  const start = (extra: string[] = [], target = 'main') => deploy(parseArgs(['--commit', NEW, '--target', target, ...extra]), {
    run, fetcher, accountId: () => world.account ?? ACCOUNT,
    inputsOf: async () => ['server/app.ts', 'functions/_lib/proof.js', 'node_modules/groq-sdk/index.mjs'],
    readFile: () => page('new'), makeDir: () => '/tmp/checkout', removeDir: (dir: string) => { if (cleanupFails) throw new Error('EPERM'); removed.push(dir); },
    wait: async () => {}, log: (line: string) => { logs.push(line); },
  } as any);
  return { start, calls, logs, removed, failCleanup: () => { cleanupFails = true; }, uploads: () => calls.filter((line) => line.includes('pages deploy ')) };
}

async function expectStop(world: World, message: RegExp, extra: string[] = []) {
  const s = setup(world);
  const error = await s.start(extra).then(() => null, (e: unknown) => e as Error);
  expect(error).toBeInstanceOf(Stop);
  expect(error!.message).toMatch(message);
  expect(s.uploads()).toEqual([]);
  expect(s.calls.some((line) => line.includes('build:pages'))).toBe(false);
  return s;
}

describe('deploy-pages stops without deploying', () => {
  test('when the commit is not on origin/main', () => expectStop({ inMain: false }, /origin\/main에 없는 커밋/));

  test('when the working folder has changes', () => expectStop({ dirty: ' M App.tsx' }, /고친 것이 남아/));

  test.each<[string, World]>([
    ['the blocked account, even under the right name', { account: OTHER }],
    ['an account this login does not have', { account: 'f'.repeat(32) }],
    ['an account with another name', { accounts: [{ id: ACCOUNT, name: 'Someone' }] }],
  ])('on %s', async (_name, world) => {
    const s = await expectStop(world, /Padiem 계정이 아닙니다/);
    expect(s.removed).toEqual(['/tmp/checkout']);
  });

  test('without an account ID', () => expectStop({ account: '' }, /계정 ID가 없습니다/));

  test.each<[string, World, RegExp]>([
    ['a server file', { changed: ['App.tsx', 'server/app.ts'] }, /server\/app\.ts/],
    ['a shared file', { changed: ['functions/_lib/proof.js'] }, /proof\.js/],
    ['a bundled package', { oldVersion: '0.9.0' }, /groq-sdk/],
  ])('when %s changed and the API server is not updated yet', async (_name, world, file) => {
    const s = await expectStop(world, new RegExp(`컴2 설치\\(승인\\) 먼저: ${NEW}. 끝나면 --after-com2로 다시 실행`));
    expect(s.removed).toEqual(['/tmp/checkout']);
    await expectStop(world, file);
  });

  test.each([[[]], [['--commit', 'main', '--target', 'main']], [['--commit', NEW, '--target', 'prod']], [['--commit', `${NEW};x`, '--target', 'main']], [['--force']]])(
    'on bad arguments %j', (args) => { expect(() => parseArgs(args)).toThrow(Stop); });
});

describe('deploy-pages deploys', () => {
  test('a screen-only change, and reports both deployment ids', async () => {
    const s = setup();
    expect(await s.start()).toEqual({ ok: true, id: 'new', previousId: 'old' });
    expect(s.uploads()).toEqual([expect.stringContaining(`pages deploy dist --project-name global-classroom --branch main --commit-hash ${NEW}`)]);
    expect(s.calls.findIndex((l) => l.includes('npm ci'))).toBeLessThan(s.calls.findIndex((l) => l.includes('build:pages')));
    expect(s.removed).toEqual(['/tmp/checkout']);
  });

  test('a server change once --after-com2 is given', async () => {
    expect((await setup({ changed: ['server/app.ts'] }).start(['--after-com2'])).ok).toBe(true);
  });

  test('a preview of the main commit without touching the auth-preview branch', async () => {
    const s = setup();
    expect(await s.start([], 'auth-preview')).toEqual({ ok: true, id: 'new-preview', previousId: 'old-preview' });
    expect(s.uploads()[0]).toContain('--branch auth-preview');
    expect(s.calls.filter((line) => line.startsWith('git') && line.includes('auth-preview'))).toEqual([]);
  });

  test('and says how to go back when the new version is not served', async () => {
    const s = setup({ served: 'old' });
    expect((await s.start()).ok).toBe(false);
    expect(s.logs.join('\n')).toContain(`--commit ${LIVE.slice(0, 7)} --target main`);
  });
});

test('a temporary folder that cannot be removed does not hide the result', async () => {
  const s = setup();
  s.failCleanup();
  expect((await s.start()).ok).toBe(true);
  expect(s.logs.at(-1)).toContain('/tmp/checkout');
});

describe('server build inputs', () => {
  test('files and packages are told apart, nested packages included', () => {
    expect(splitInputs(['server/a.ts', 'node_modules/@google/genai/x.js', 'node_modules/a/node_modules/b/y.js'])).toEqual({
      files: ['scripts/build-server.mjs', 'server/a.ts'],
      packages: ['node_modules/@google/genai', 'node_modules/a/node_modules/b'],
    });
    expect(serverChanges({ inputs: ['server/a.ts'], changedFiles: ['server/unused.ts', 'package.json'], oldLock: {}, newLock: {} })).toEqual([]);
  });

  test('entry and alias stay those of build-server.mjs', () => {
    const read = (name: string) => readFileSync(path.resolve(import.meta.dirname, '../../scripts', name), 'utf8');
    for (const line of ["entryPoints: ['server/index.ts']", "alias: { '@netlify/blobs': './server/localBlobs.ts' }"]) {
      expect(read('build-server.mjs')).toContain(line);
      expect(read('deploy-pages.mjs')).toContain(line);
    }
  });
});
