// End to end on this machine: Pages proxy -> API server bundle -> fake AI provider.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createProxy } from '../../functions/_lib/proxy.js';
import { ROUTES } from '../../functions/_lib/routes.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SECRET = 'integration-test-secret-'.padEnd(40, 'x');

let dir = '';
let provider: Server;
let providerUrl = '';
let api: ChildProcess;
let apiOrigin = '';
let output = '';
const uploads: number[] = [];

const answer = JSON.stringify({
  code: 'ko', confidence: 0.9, originalText: 'a', translatedText: 'b',
  title: 'title', summary: 'summary', shouldAnswer: true, answer: 'answer',
});

function startProvider(): Promise<void> {
  provider = createServer(async (req, res) => {
    let size = 0;
    for await (const chunk of req) size += chunk.length;
    const url = req.url ?? '';
    const json = (body: unknown, headers = {}) => {
      res.writeHead(200, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    if (url.includes('/audio/transcriptions')) { uploads.push(size); return json({ text: 'hello' }); }
    if (url.includes('/chat/completions')) return json({ choices: [{ message: { content: answer } }] });
    if (url.includes('auth_tokens')) return json({ name: 'auth_tokens/test' });
    if (url.includes('/resumable')) {
      uploads.push(size);
      return json({ file: { name: 'files/a', uri: 'https://files.test/a', mimeType: 'audio/wav' } }, { 'x-goog-upload-status': 'final' });
    }
    if (url.includes('/upload/')) return json({}, { 'x-goog-upload-url': `${providerUrl}/resumable`, 'x-goog-upload-status': 'active' });
    const part = url.includes('tts') ? { inlineData: { mimeType: 'audio/pcm', data: 'AAAA' } } : { text: answer };
    return json({ candidates: [{ content: { parts: [part] } }] });
  });
  return new Promise((resolve) => provider.listen(0, '127.0.0.1', () => {
    providerUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
    resolve();
  }));
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => { probe.listen(0, '127.0.0.1', () => resolve()); });
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function startApi(): Promise<void> {
  const port = await freePort();
  apiOrigin = `http://127.0.0.1:${port}`;
  const guard = pathToFileURL(path.join(ROOT, 'tests/unit/helpers/localOnlyNetwork.mjs')).href;
  api = spawn(process.execPath, ['--import', guard, path.join(dir, 'server.mjs')], {
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      GC_API_PORT: String(port), GC_PROXY_SECRET: SECRET, GC_TRIAL_DB: path.join(dir, 'trial.sqlite'),
      GEMINI_API_KEY: 'fake', GROQ_API_KEY: 'fake',
      GOOGLE_GEMINI_BASE_URL: providerUrl, GROQ_BASE_URL: providerUrl,
    } as NodeJS.ProcessEnv,
  });
  api.stdout!.on('data', (chunk) => { output += chunk; });
  api.stderr!.on('data', (chunk) => { output += chunk; });
  for (let i = 0; i < 100; i += 1) {
    const ok = await fetch(`${apiOrigin}/healthz`).then((r) => r.ok, () => false);
    if (ok) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`API server did not start: ${output}`);
}

async function stopApi(): Promise<void> {
  const exited = new Promise((resolve) => api.once('exit', resolve));
  api.kill();
  await exited;
}

const proxy = createProxy();

function call(name: string, init: { body?: BodyInit; headers?: Record<string, string>; ip?: string } = {}) {
  const method = ROUTES.get(`/api/${name}`)!.method;
  return proxy({
    env: { GC_API_ORIGIN: apiOrigin, GC_PROXY_SECRET: SECRET },
    request: new Request(`https://app.test/api/${name}`, {
      method,
      headers: { 'cf-connecting-ip': init.ip ?? '203.0.113.1', ...init.headers },
      ...(method === 'POST' ? { body: init.body, duplex: 'half' } : {}),
    } as RequestInit),
  });
}

const post = (name: string, body: unknown, options: { headers?: Record<string, string>; ip?: string } = {}) =>
  call(name, { ...options, body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...options.headers } });

function audioForm(bytes: number): FormData {
  const form = new FormData();
  form.append('audio', new Blob([new Uint8Array(bytes)], { type: 'audio/wav' }), 'a.wav');
  form.append('account', '1');
  return form;
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'gc-api-'));
  await promisify(execFile)(process.execPath, [path.join(ROOT, 'scripts/build-server.mjs'), path.join(dir, 'server.mjs')]);
  await startProvider();
  await startApi();
}, 60_000);

afterAll(async () => {
  if (api && api.exitCode === null) await stopApi();
  provider?.close();
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('#125 proxy to API server', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]).toString('base64');
  const wav = `data:audio/wav;base64,${Buffer.alloc(3000).toString('base64')}`;
  const requests: Array<[string, unknown, string]> = [
    ['detect-language', { text: '안녕하세요' }, 'code'],
    ['interview-answer', { text: 'Tell me about yourself.', answerLanguage: 'en' }, 'answer'],
    ['live-token', { model: 'gemini-3.5-transcribe-live' }, 'token'],
    ['session-metadata', { history: 'hello there' }, 'title'],
    ['summarize', { history: 'hello there' }, 'summary'],
    ['transcribe', { audioDataUrl: wav, language: 'ko' }, 'text'],
    ['translate', { text: 'hello', from: 'English', to: 'Korean' }, 'translated'],
    ['tts', { text: 'hello' }, 'audioBase64'],
    ['vision', { base64Image: jpeg, langA: 'ko', langB: 'en' }, 'originalText'],
  ];

  test.each(requests)('%s runs through the shared function code', async (name, body, field) => {
    // The per-client bucket is shared by all endpoints, so each one gets its own address.
    const response = await post(name, body, { ip: `192.0.2.${requests.findIndex(([n]) => n === name) + 1}` });
    const data = await response.json();
    expect({ status: response.status, data }).toMatchObject({ status: 200 });
    expect(data).toHaveProperty(field);
  });

  test('transcribe-accounts reports availability only', async () => {
    const response = await call('transcribe-accounts');
    expect(await response.json()).toEqual({ accounts: { 1: true, 2: false }, defaultAccount: '1' });
  });

  test('a file close to 4MB passes and the declared limit is 2 per 60s per client', async () => {
    const send = (ip: string, bytes = 1000) => call('transcribe-file', { ip, body: audioForm(bytes) });
    const large = await send('198.51.100.1', 4 * 1024 * 1024 - 1024);
    expect(large.status).toBe(200);
    expect(uploads.at(-1)).toBe(4 * 1024 * 1024 - 1024);
    expect((await send('198.51.100.1')).status).toBe(200);
    const limited = await send('198.51.100.1');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await send('198.51.100.2')).status).toBe(200);
  });

  test('the 4MB file and 3MB audio limits stay the ones in the function code', async () => {
    const file = await call('transcribe-file', { ip: '198.51.100.3', body: audioForm(4 * 1024 * 1024 + 20_000) });
    expect(file.status).toBe(413);
    expect((await file.json()).error).toContain('4MB');
    const audio = (bytes: number) => `data:audio/wav;base64,${Buffer.alloc(bytes).toString('base64')}`;
    const ok = await post('transcribe', { audioDataUrl: audio(3 * 1024 * 1024), language: 'ko' }, { ip: '198.51.100.3' });
    expect(ok.status).toBe(200);
    const over = await post('transcribe', { audioDataUrl: audio(3 * 1024 * 1024 + 3), language: 'ko' }, { ip: '198.51.100.3' });
    expect(over.status).toBe(413);
  });

  test('the trial count drops per call, survives a restart and ends at the same limit', async () => {
    const trial = (n: number, device = 'device-token-0001') => post('live-token', { model: 'gemini-3.5-transcribe-live' }, {
      headers: { 'x-device-id': device, 'x-trial-session': `session-${String(n).padStart(6, '0')}` },
    });
    for (const [n, left] of [[1, '29'], [2, '28']] as const) {
      expect((await trial(n)).headers.get('x-trial-remaining')).toBe(left);
    }
    await stopApi();
    await startApi();
    const third = await trial(3);
    expect(third.headers.get('x-trial-remaining')).toBe('27');
    expect(third.headers.get('x-trial-store')).toBe('blobs');
    for (let n = 4; n <= 30; n += 1) expect((await trial(n)).status).toBe(200);
    const exhausted = await trial(31);
    expect(exhausted.status).toBe(429);
    expect(await exhausted.json()).toMatchObject({ code: 'trial_exhausted', reason: 'device_limit' });
    expect((await trial(1, 'device-token-0002')).headers.get('x-trial-remaining')).toBe('29');
  }, 30_000);

  test('direct calls without a valid proof are refused, whatever address they claim', async () => {
    const headers = { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.1', 'x-gc-client-ip': '203.0.113.1' };
    const response = await fetch(`${apiOrigin}/api/translate`, { method: 'POST', headers, body: '{}' });
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe('proxy_proof_required');
    expect((await fetch(`${apiOrigin}/healthz`, { headers: { 'cf-ray': 'x' } })).status).toBe(403);
  });

  test('logs carry neither the secret nor blocked outbound attempts', () => {
    expect(output).not.toContain(SECRET);
    expect(output).not.toContain('outbound connection blocked');
  });
});
