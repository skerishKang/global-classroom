// Deploys one main commit to Cloudflare Pages with the Wrangler login of this machine.
//
//   node scripts/deploy-pages.mjs --commit <SHA> --target main|auth-preview [--after-com2]
//
// The build runs in a fresh temporary checkout, so nothing local reaches the site.
// The account ID is read from GC_PAGES_ACCOUNT_ID or ~/.global-classroom/pages-account-id.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT = 'global-classroom';
const ACCOUNT_NAME = 'Padiem';
// The same login can also see another account whose ID ends like this. Never deploy there.
const BLOCKED_ACCOUNT_SUFFIX = '6932';
const WRANGLER = 'wrangler@4.177.0';
const LIVE = 'https://classroom.padiem.net';
export const TARGETS = {
  main: { environment: 'production', origins: [LIVE, 'https://global-classroom-8ff.pages.dev'] },
  'auth-preview': { environment: 'preview', origins: ['https://auth-preview.global-classroom-8ff.pages.dev'] },
};
const USAGE = '사용법: node scripts/deploy-pages.mjs --commit <SHA> --target main|auth-preview [--after-com2]';

/** An expected refusal: nothing was deployed. */
export class Stop extends Error {}

export function parseArgs(argv) {
  const options = { commit: '', target: '', afterCom2: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--after-com2') options.afterCom2 = true;
    else if (argv[i] === '--commit') options.commit = argv[i += 1] ?? '';
    else if (argv[i] === '--target') options.target = argv[i += 1] ?? '';
    else throw new Stop(`알 수 없는 인자: ${argv[i]}\n${USAGE}`);
  }
  if (!/^[0-9a-f]{7,40}$/.test(options.commit) || !Object.hasOwn(TARGETS, options.target)) throw new Stop(USAGE);
  return options;
}

/** Runs a command. Arguments are fixed words or validated hashes, so joining them for the Windows shell is safe. */
export function runCommand(command, args, { cwd, env, inherit = false } = {}) {
  const viaShell = process.platform === 'win32' && command !== 'git';
  const result = spawnSync(viaShell ? [command, ...args].join(' ') : command, viaShell ? [] : args, {
    cwd,
    env: { ...process.env, ...env },
    shell: viaShell,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', inherit ? 'inherit' : 'pipe', inherit ? 'inherit' : 'pipe'],
  });
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function readAccountId() {
  if (process.env.GC_PAGES_ACCOUNT_ID) return process.env.GC_PAGES_ACCOUNT_ID.trim();
  try {
    return readFileSync(path.join(homedir(), '.global-classroom', 'pages-account-id'), 'utf8').trim();
  } catch {
    return '';
  }
}

/** Every file the API server bundle is made of, relative to the checkout. */
async function bundleInputs(checkout) {
  const { build, stop } = createRequire(path.join(checkout, 'package.json'))('esbuild');
  // Entry and alias as in scripts/build-server.mjs.
  const { metafile } = await build({
    absWorkingDir: checkout,
    entryPoints: ['server/index.ts'],
    alias: { '@netlify/blobs': './server/localBlobs.ts' },
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    metafile: true,
    write: false,
    outfile: 'server.mjs',
    logLevel: 'silent',
  });
  // The esbuild service keeps its program file open, and Windows cannot delete an open file.
  await stop();
  return Object.keys(metafile.inputs);
}

/** Splits bundle inputs into repository files and lockfile keys of the bundled packages. */
export function splitInputs(inputs) {
  const files = new Set(['scripts/build-server.mjs']);
  const packages = new Set();
  for (const input of inputs) {
    const found = input.match(/^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+/);
    if (found) packages.add(found[0]);
    else files.add(input);
  }
  return { files: [...files].sort(), packages: [...packages].sort() };
}

/**
 * Only the inputs of the new commit are needed: when a file leaves the bundle,
 * the file that imported it has changed as well.
 */
export function serverChanges({ inputs, changedFiles, oldLock, newLock }) {
  const { files, packages } = splitInputs(inputs);
  const changed = new Set(changedFiles);
  const version = (lock, key) => `${lock.packages?.[key]?.version} ${lock.packages?.[key]?.integrity}`;
  return [
    ...files.filter((file) => changed.has(file)),
    ...packages.filter((key) => version(oldLock, key) !== version(newLock, key)),
  ];
}

export const assetNames = (html) => [...new Set(html.match(/\/assets\/[\w.-]+\.(?:js|css)/g) ?? [])].sort().join(' ');

const defaults = {
  run: runCommand,
  fetcher: (url) => fetch(url, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(15_000) }),
  accountId: readAccountId,
  inputsOf: bundleInputs,
  readFile: (file) => readFileSync(file, 'utf8'),
  makeDir: () => mkdtempSync(path.join(tmpdir(), 'gc-pages-')),
  removeDir: (dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }),
  wait: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  log: console.log,
};

export async function deploy(options, overrides = {}) {
  const { run, fetcher, accountId, inputsOf, readFile, makeDir, removeDir, wait, log } = { ...defaults, ...overrides };
  const target = TARGETS[options.target];
  const must = (command, args, settings) => {
    const result = run(command, args, settings);
    if (result.code !== 0) throw new Error(`${command} ${args.slice(0, 3).join(' ')} 실패\n${result.stderr}`.trim());
    return result.stdout.trim();
  };

  // 1. The working folder and the commit.
  if (must('git', ['status', '--porcelain'], { cwd: ROOT })) {
    throw new Stop('작업 폴더에 고친 것이 남아 있습니다. 커밋하거나 정리한 뒤 다시 실행하세요.');
  }
  must('git', ['fetch', '--quiet', 'origin', 'main'], { cwd: ROOT });
  const resolved = run('git', ['rev-parse', '--verify', '--quiet', `${options.commit}^{commit}`], { cwd: ROOT });
  const commit = resolved.stdout.trim();
  if (resolved.code !== 0 || run('git', ['merge-base', '--is-ancestor', commit, 'origin/main'], { cwd: ROOT }).code !== 0) {
    throw new Stop(`origin/main에 없는 커밋입니다: ${options.commit}`);
  }

  const dir = makeDir();
  try {
    // 2. The account. Wrangler runs in the empty folder, away from any cached project settings.
    const account = accountId();
    if (!/^[0-9a-f]{32}$/.test(account)) {
      throw new Stop('계정 ID가 없습니다. GC_PAGES_ACCOUNT_ID 또는 ~/.global-classroom/pages-account-id 에 넣으세요.');
    }
    const wrangler = (args, settings) =>
      must('npx', ['--yes', WRANGLER, ...args], { cwd: dir, env: { CLOUDFLARE_ACCOUNT_ID: account }, ...settings });
    const known = JSON.parse(wrangler(['whoami', '--json'])).accounts?.find(({ id }) => id === account);
    if (account.endsWith(BLOCKED_ACCOUNT_SUFFIX) || known?.name !== ACCOUNT_NAME) {
      throw new Stop(`${ACCOUNT_NAME} 계정이 아닙니다(끝 ${account.slice(-4)}). wrangler 로그인과 계정 ID를 확인하세요.`);
    }

    // 3. What is live now. After a rollback the newest deployment is not the live one, so match by assets.
    const list = (environment) =>
      JSON.parse(wrangler(['pages', 'deployment', 'list', '--project-name', PROJECT, '--environment', environment, '--json']));
    const pageAssets = async (origin) => {
      try {
        const response = await fetcher(`${origin}/`);
        return response.status === 200 ? assetNames(await response.text()) : '';
      } catch {
        return '';
      }
    };
    const findLive = async (deployments, origin) => {
      const assets = await pageAssets(origin);
      for (const item of assets ? deployments.slice(0, 10) : []) {
        if (await pageAssets(item.Deployment) === assets) return item;
      }
      return deployments[0];
    };
    const production = await findLive(list('production'), LIVE);
    const ofTarget = () => list(target.environment).filter((item) => item.Branch === options.target);
    const previous = options.target === 'main' ? production : ofTarget()[0];

    // 4. A clean checkout.
    const origin = must('git', ['remote', 'get-url', 'origin'], { cwd: ROOT });
    must('git', ['init', '--quiet'], { cwd: dir });
    must('git', ['remote', 'add', 'origin', origin], { cwd: dir });
    must('git', ['fetch', '--quiet', 'origin', 'main'], { cwd: dir });
    must('git', ['checkout', '--quiet', '--detach', commit], { cwd: dir });
    must('npm', ['ci', '--no-audit', '--no-fund'], { cwd: dir, inherit: true });

    // 5. The API server is installed separately and has to be first.
    if (!options.afterCom2) {
      const base = run('git', ['rev-parse', '--verify', '--quiet', `${production?.Source || 'none'}^{commit}`], { cwd: dir });
      if (base.code !== 0) {
        throw new Stop('운영에 배포된 커밋을 알 수 없어 서버 변경을 비교하지 못했습니다. 컴2가 최신인지 확인한 뒤 --after-com2로 다시 실행하세요.');
      }
      const live = base.stdout.trim();
      const changes = serverChanges({
        inputs: await inputsOf(dir),
        changedFiles: must('git', ['diff', '--name-only', '--no-renames', live, commit], { cwd: dir }).split('\n'),
        oldLock: JSON.parse(must('git', ['show', `${live}:package-lock.json`], { cwd: dir })),
        newLock: JSON.parse(must('git', ['show', `${commit}:package-lock.json`], { cwd: dir })),
      });
      if (changes.length > 0) {
        throw new Stop(`컴2 설치(승인) 먼저: ${commit}. 끝나면 --after-com2로 다시 실행\n바뀐 서버 파일:\n${changes.map((name) => `  ${name}`).join('\n')}`);
      }
    }

    // 6. Build and upload.
    must('npm', ['run', 'build:pages'], { cwd: dir, inherit: true });
    const built = assetNames(readFile(path.join(dir, 'dist', 'index.html')));
    if (!built) throw new Error('빌드 결과에 assets 파일이 없습니다.');
    wrangler(['pages', 'deploy', 'dist', '--project-name', PROJECT, '--branch', options.target, '--commit-hash', commit], { inherit: true });

    // 7. Check every address until the new version is served.
    const problemOf = async (site) => {
      if (await pageAssets(site) !== built) return '새 판이 아님';
      for (const [route, status] of [['/auth/me', 401], ['/api/no-such-route', 404]]) {
        try {
          const response = await fetcher(`${site}${route}`);
          if (response.status !== status) return `${route} ${response.status}(기대 ${status})`;
          await response.json();
        } catch {
          return `${route} JSON 응답 아님`;
        }
      }
      return '';
    };
    const problems = [];
    for (const site of target.origins) {
      let problem = await problemOf(site);
      for (let i = 0; i < 12 && problem; i += 1) {
        await wait(5000);
        problem = await problemOf(site);
      }
      log(`${problem ? '실패' : '정상'}: ${site}${problem ? ` — ${problem}` : ''}`);
      if (problem) problems.push(site);
    }

    const current = ofTarget()[0];
    log(`새 배포 id: ${current?.Id} (${commit})`);
    log(`되돌릴 때 쓸 이전 배포 id: ${previous ? `${previous.Id} (${previous.Source})` : '없음'}`);
    if (problems.length > 0 && previous) {
      log(`되돌리기: Cloudflare Pages 배포 목록에서 ${previous.Id}로 되돌리거나 다음을 실행하세요.`);
      log(`  node scripts/deploy-pages.mjs --commit ${previous.Source} --target ${options.target} --after-com2`);
    }
    return { ok: problems.length === 0, id: current?.Id, previousId: previous?.Id };
  } finally {
    // A leftover folder must not hide the result above.
    try {
      removeDir(dir);
    } catch {
      log(`임시 폴더를 지우지 못했습니다: ${dir}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const { ok } = await deploy(parseArgs(process.argv.slice(2)));
    process.exitCode = ok ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Stop ? `배포하지 않았습니다. ${error.message}` : `중단: ${error.message}`);
    process.exitCode = error instanceof Stop ? 2 : 1;
  }
}
