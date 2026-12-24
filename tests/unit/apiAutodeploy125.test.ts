// Runs the real autodeploy.sh against a temporary repository. systemctl and
// install.sh are stand-ins, and the health answers come from this process.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

const HOST_FILES = path.resolve(import.meta.dirname, '../../deploy/host-com2/global-classroom-api');
const UNIT = 'global-classroom-api.service';

let dir = '';
let server: Server;
/** Health is judged by what is "installed", like a real broken release. */
const installedVersion = () => readFileSync(path.join(dir, 'app/server.mjs'), 'utf8').trim();

const git = (...args: string[]) => execFileSync('git', args, {
  cwd: path.join(dir, 'origin'), encoding: 'utf8',
  env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@test.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@test.invalid' },
}).trim();

function commit(file: string, content: string): string {
  const target = path.join(dir, 'origin', file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
  git('add', '-A');
  git('commit', '-qm', file);
  return git('rev-parse', 'HEAD');
}

function deploy(...args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn('bash', [path.join(HOST_FILES, 'autodeploy.sh'), ...args], {
      env: {
        ...process.env,
        AUTODEPLOY_APP: path.join(dir, 'app'), AUTODEPLOY_STATE_DIR: path.join(dir, 'state'),
        AUTODEPLOY_REMOTE: path.join(dir, 'origin'), GC_DEPLOY_LOCK: path.join(dir, 'lock'),
        GC_INSTALL_UNIT_DIR: path.join(dir, 'units'), AUTODEPLOY_NODE: process.execPath,
        AUTODEPLOY_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        AUTODEPLOY_OBSERVE_SECONDS: '0', AUTODEPLOY_RETRIES: '2', AUTODEPLOY_RETRY_SLEEP: '0',
        AUTODEPLOY_SYSTEMCTL: path.join(dir, 'systemctl'), AUTODEPLOY_INSTALL_SH: path.join(dir, 'install.sh'),
      },
    });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.on('close', (code) => resolve({ code, out }));
  });
}

const state = () => JSON.parse(readFileSync(path.join(dir, 'state/state.json'), 'utf8'));

describe.skipIf(process.platform !== 'linux')('#125 API auto-deploy', { timeout: 60_000 }, () => {
  let first = '';

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'gc-deploy-'));
    for (const name of ['origin', 'app', 'state', 'units']) mkdirSync(path.join(dir, name));
    git('init', '-q', '-b', 'main');
    first = commit('server/version', 'v1');
    writeFileSync(path.join(dir, 'app/server.mjs'), 'v1\n');
    writeFileSync(path.join(dir, 'app/.env'), 'GC_PROXY_SECRET=keep\n');
    writeFileSync(path.join(dir, 'app', UNIT), 'unit v1\n');
    writeFileSync(path.join(dir, 'state/state.json'), JSON.stringify({ installed_sha: first }));
    writeFileSync(path.join(dir, 'systemctl'), `#!/bin/sh\necho "$@" >> '${dir}/systemctl.log'\n`);
    writeFileSync(path.join(dir, 'install.sh'), `cp "$3/server/version" '${dir}/app/server.mjs'\necho 'unit new' > '${dir}/units/${UNIT}'\n`);
    chmodSync(path.join(dir, 'systemctl'), 0o755);
    server = createServer((req, res) => {
      const healthy = installedVersion() !== 'broken';
      res.writeHead(req.url === '/healthz' ? (healthy ? 200 : 503) : 403).end();
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()); });
  });

  afterEach(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('installs only the approved main commit', async () => {
    const sha = commit('server/version', 'v2');
    expect((await deploy('run')).out).toContain('reason=not_approved');
    expect(installedVersion()).toBe('v1');

    expect((await deploy('approve', 'main')).code).toBe(2);
    await deploy('approve', sha);
    const run = await deploy('run');
    expect(run.out).toContain(`AUTODEPLOY=INSTALLED sha=${sha}`);
    expect(run.code).toBe(0);
    expect(installedVersion()).toBe('v2');
    expect(state()).toMatchObject({ installed_sha: sha, result: 'installed' });
    expect((await deploy('run')).out).toContain('reason=same_sha');

    // An approval does not carry over to a later commit.
    commit('server/version', 'v3');
    expect((await deploy('run')).out).toContain('reason=not_approved');
    expect(installedVersion()).toBe('v2');
  });

  test('restores the previous release and does not retry the same commit', async () => {
    const sha = commit('server/version', 'broken');
    await deploy('approve', sha);
    const run = await deploy('run');
    expect(run.code).toBe(1);
    expect(run.out).toContain('AUTODEPLOY=ROLLED_BACK');
    expect(run.out).toContain('health=200');
    expect(installedVersion()).toBe('v1');
    expect(readFileSync(path.join(dir, 'units', UNIT), 'utf8')).toBe('unit v1\n');
    expect(readFileSync(path.join(dir, 'app/.env'), 'utf8')).toBe('GC_PROXY_SECRET=keep\n');
    expect(state()).toMatchObject({ installed_sha: first, rolled_back_sha: sha, result: 'rolled_back', failed_stage: 'health_503' });
    expect((await deploy('run')).out).toContain('reason=rolled_back_same_sha');

    const fixed = commit('server/version', 'v2');
    await deploy('approve', fixed);
    expect((await deploy('run')).out).toContain('AUTODEPLOY=INSTALLED');
  });

  test('a screen-only commit is recorded without an installation', async () => {
    const sha = commit('App.tsx', 'screen');
    expect((await deploy('run')).out).toContain('reason=no_api_change');
    expect(state().installed_sha).toBe(sha);
    expect(existsSync(path.join(dir, 'systemctl.log'))).toBe(false);
    expect(readdirSync(path.join(dir, 'state/backups'))).toEqual([]);
  });

  test('waits for another deployment holding the shared lock', async () => {
    const holder = spawn('flock', [path.join(dir, 'lock'), 'sleep', '5']);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await deploy('run')).out).toContain('reason=locked');
    holder.kill();
  });

  test('never guesses the installed commit', async () => {
    rmSync(path.join(dir, 'state/state.json'));
    const run = await deploy('run');
    expect(run.code).toBe(1);
    expect(run.out).toContain('stage=installed_sha_missing_or_unknown');
  });
});
