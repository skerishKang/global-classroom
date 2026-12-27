import { createHmac } from 'node:crypto';
import { describe, expect, test, vi } from 'vitest';
import { readConfig } from '../../server/config';
import {
  FEEDBACK_ALLOWED_HOSTS,
  FEEDBACK_INGEST_URL,
  FEEDBACK_MAX_AGE_MS,
  FEEDBACK_RECORD_RETENTION_MS,
  FEEDBACK_STORE,
  createFeedbackEndpoint,
  feedbackSignature,
  type FeedbackStore,
} from '../../server/feedback';
import type { ApiRequest } from '../../server/handlers';

const SECRET = 'feedback-test-secret'.padEnd(40, 'f');
const SUBJECT = 'sub_testaccount1';
const T0 = Date.UTC(2026, 0, 1, 10, 0, 0);
const DAY_MS = 24 * 60 * 60 * 1000;

class MemoryStore implements FeedbackStore {
  data = new Map<string, string>();
  async get(key: string): Promise<unknown> {
    const raw = this.data.get(key);
    return raw === undefined ? null : JSON.parse(raw);
  }
  async setJSON(key: string, value: unknown): Promise<void> {
    this.data.set(key, JSON.stringify(value));
  }
  async list(): Promise<{ blobs: Array<{ key: string }> }> {
    return { blobs: [...this.data.keys()].map((key) => ({ key })) };
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key);
  }
  json(key: string): any {
    return JSON.parse(this.data.get(key)!);
  }
  keys(): string[] {
    return [...this.data.keys()];
  }
}

/** Initial saves work; every later update (after a send attempt) fails. */
class FailingUpdateStore extends MemoryStore {
  async setJSON(key: string, value: unknown): Promise<void> {
    if (this.data.has(key)) throw new Error('storage write failed');
    return super.setJSON(key, value);
  }
}

type FetchCall = { url: string; init: any; bytes: Buffer };

function fakeFetch(replies: Array<number | (() => Promise<Response>)>) {
  const calls: FetchCall[] = [];
  let index = 0;
  const fetcher = vi.fn(async (url: any, init: any) => {
    const bytes = Buffer.from(init.body);
    calls.push({ url: String(url), init, bytes });
    const reply = replies[Math.min(index, replies.length - 1)];
    index += 1;
    if (typeof reply === 'function') return reply();
    return new Response(null, { status: reply ?? 200 });
  });
  return { fetcher: fetcher as unknown as typeof fetch, calls, spy: fetcher };
}

function makeEndpoint(options: {
  store?: MemoryStore;
  secret?: string | null;
  now?: () => number;
  fetcher?: typeof fetch;
  ingestUrl?: string;
  logger?: (line: string) => void;
} = {}) {
  const store = options.store ?? new MemoryStore();
  const lines: string[] = [];
  const endpoint = createFeedbackEndpoint({
    store,
    secret: 'secret' in options ? options.secret : SECRET,
    now: options.now ?? (() => T0),
    fetcher: options.fetcher ?? fakeFetch([200]).fetcher,
    ingestUrl: options.ingestUrl,
    logger: options.logger ?? ((line) => lines.push(line)),
  });
  return { endpoint, store, lines };
}

function request(
  body: unknown,
  options: { raw?: Buffer; subject?: string | null; clientHost?: string } = {},
): ApiRequest {
  return {
    method: 'POST',
    path: '/api/feedback',
    headers: { 'content-type': 'application/json' },
    body: options.raw ?? Buffer.from(JSON.stringify(body)),
    clientHost: options.clientHost ?? 'classroom.padiem.net',
    ...(options.subject === null ? {} : { subject: options.subject ?? SUBJECT }),
  };
}

const valid = { category: 'bug', body: 'hello there' };

describe('feedback endpoint availability and validation', () => {
  test('the store name is gc-feedback', () => {
    expect(FEEDBACK_STORE).toBe('gc-feedback');
  });

  test.each([
    ['missing', undefined],
    ['empty', ''],
    ['short', 'x'.repeat(31)],
  ])('%s GC_FEEDBACK_SECRET disables only feedback with 503', async (_label, secret) => {
    const fetcher = fakeFetch([200]);
    const { endpoint, store } = makeEndpoint({ secret: secret as any, fetcher: fetcher.fetcher });
    const res = await endpoint.run(request(valid));
    expect(res.status).toBe(503);
    expect(JSON.parse(res.body).code).toBe('feedback_unavailable');
    expect(store.keys()).toEqual([]);
    endpoint.start();
    await endpoint.processPending();
    endpoint.stop();
    expect(fetcher.calls).toHaveLength(0);
  });

  test('preview or unknown hosts are 503 without storing or sending', async () => {
    for (const host of ['preview--global-classroom.pages.dev', 'localhost:5180', 'app.test', '']) {
      const fetcher = fakeFetch([200]);
      const { endpoint, store } = makeEndpoint({ fetcher: fetcher.fetcher });
      const res = await endpoint.run(request(valid, { clientHost: host }));
      expect(res.status, host).toBe(503);
      expect(JSON.parse(res.body).code).toBe('feedback_unavailable');
      expect(store.keys()).toEqual([]);
      expect(fetcher.calls).toHaveLength(0);
    }
  });

  test('both production addresses are accepted and no account is 401', async () => {
    for (const host of FEEDBACK_ALLOWED_HOSTS) {
      const { endpoint } = makeEndpoint();
      const res = await endpoint.run(request(valid, { clientHost: host }));
      expect(res.status, host).toBe(202);
      await endpoint.processPending();
      endpoint.stop();
    }
    const { endpoint } = makeEndpoint();
    const noAccount = await endpoint.run(request(valid, { subject: null }));
    expect(noAccount.status).toBe(401);
    expect(JSON.parse(noAccount.body).code).toBe('login_required');
  });

  test.each([
    ['malformed JSON', '{not json'],
    ['array', '[]'],
    ['null', 'null'],
    ['missing body', '{"category":"bug"}'],
    ['missing category', '{"body":"x"}'],
    ['extra field', '{"category":"bug","body":"x","extra":1}'],
    ['wrong category', '{"category":"spam","body":"x"}'],
    ['empty body', '{"category":"bug","body":"   "}'],
    ['body over 2000 chars', JSON.stringify({ category: 'bug', body: 'x'.repeat(2001) })],
    ['non-string body', '{"category":"bug","body":123}'],
  ])('%s is 400 invalid_feedback and stores nothing', async (_label, raw) => {
    const { endpoint, store } = makeEndpoint();
    const res = await endpoint.run(request(null, { raw: Buffer.from(raw) }));
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body).code).toBe('invalid_feedback');
    expect(store.keys()).toEqual([]);
  });

  test('a body over 16KB is 413 before JSON validation', async () => {
    const { endpoint, store } = makeEndpoint();
    const raw = Buffer.from(JSON.stringify(valid).padEnd(16 * 1024 + 1, ' '));
    const res = await endpoint.run(request(null, { raw }));
    expect(res.status).toBe(413);
    expect(JSON.parse(res.body).code).toBe('request_too_large');
    expect(store.keys()).toEqual([]);
  });

  test('a trimmed body of 1 to 2000 characters is accepted and trimming is sent', async () => {
    const fetcher = fakeFetch([200]);
    const { endpoint } = makeEndpoint({ fetcher: fetcher.fetcher });
    const ok = await endpoint.run(request({ category: 'feature', body: '  ' + '가'.repeat(2000) + '  ' }));
    expect(ok.status).toBe(202);
    await endpoint.processPending();
    endpoint.stop();
    const payload = JSON.parse(fetcher.calls[0].bytes.toString('utf8'));
    expect(payload.category).toBe('feature');
    expect(payload.body).toBe('가'.repeat(2000));
  });
});

describe('feedback storage, numbering and daily limit', () => {
  test('saves and answers 202 {"ok":true} without waiting for the send', async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    const fetcher = vi.fn(async () => pending);
    const { endpoint, store } = makeEndpoint({ fetcher: fetcher as unknown as typeof fetch });
    const res = await endpoint.run(request(valid));
    expect(res.status).toBe(202);
    expect(res.body).toBe('{"ok":true}');
    expect(store.json(String(T0))).toMatchObject({ status: 'pending', body: 'hello there' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetcher).toHaveBeenCalledTimes(1);
    release(new Response(null, { status: 200 }));
    await endpoint.processPending();
    endpoint.stop();
    expect(store.json(String(T0)).status).toBe('sent');
  });

  test('two saves in the same millisecond get different feedback numbers', async () => {
    const fetcher = fakeFetch([200]);
    const { endpoint, store } = makeEndpoint({ fetcher: fetcher.fetcher, now: () => T0 });
    const [a, b] = await Promise.all([
      endpoint.run(request({ category: 'bug', body: 'first' })),
      endpoint.run(request({ category: 'other', body: 'second' })),
    ]);
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    expect(store.keys().sort()).toEqual([String(T0), String(T0 + 1)].sort());
    await endpoint.processPending();
    endpoint.stop();
  });

  test('the 11th feedback on a Korean date is 429 and the next Korean day works', async () => {
    let now = Date.UTC(2026, 0, 1, 14, 0, 0); // 23:00 KST
    const fetcher = fakeFetch([200]);
    const { endpoint, store } = makeEndpoint({ fetcher: fetcher.fetcher, now: () => now });
    for (let i = 0; i < 10; i += 1) {
      const res = await endpoint.run(request({ category: 'bug', body: `feedback ${i}` }));
      expect(res.status, String(i)).toBe(202);
      await endpoint.processPending();
      now += 1;
    }
    const eleventh = await endpoint.run(request({ category: 'bug', body: 'too many' }));
    expect(eleventh.status).toBe(429);
    expect(JSON.parse(eleventh.body).code).toBe('feedback_daily_limit');
    expect(store.keys()).toHaveLength(10);

    now = Date.UTC(2026, 0, 1, 15, 0, 1); // 00:00:01 next KST day
    const nextDay = await endpoint.run(request({ category: 'bug', body: 'next day' }));
    expect(nextDay.status).toBe(202);
    await endpoint.processPending();
    endpoint.stop();
    expect(store.keys()).toHaveLength(11);
  });
});

describe('feedback forwarding body and signature', () => {
  test('sends exactly the signed bytes with the ten-field body and headers', async () => {
    const fetcher = fakeFetch([200]);
    const { endpoint } = makeEndpoint({ fetcher: fetcher.fetcher, now: () => T0 });
    const res = await endpoint.run(request({ category: 'inconvenient', body: '  번역이 안 됩니다  ' }));
    expect(res.status).toBe(202);
    await endpoint.processPending();
    endpoint.stop();

    expect(fetcher.calls).toHaveLength(1);
    const call = fetcher.calls[0];
    expect(call.url).toBe(FEEDBACK_INGEST_URL);
    expect(call.url).toBe('https://chat.padiem.net/api/site-feedback/ingest');
    expect(call.init.method).toBe('POST');
    expect(call.init.redirect).toBe('manual');

    const expectedBody = JSON.stringify({
      event: 'new',
      feedbackId: T0,
      body: '번역이 안 됩니다',
      status: 'received',
      append: null,
      isAiCustomer: null,
      accountSubjectId: SUBJECT,
      category: 'inconvenient',
      title: '',
      createdAt: new Date(T0).toISOString(),
    });
    expect(call.bytes.toString('utf8')).toBe(expectedBody);
    const parsed = JSON.parse(call.bytes.toString('utf8'));
    expect(Object.keys(parsed)).toEqual([
      'event', 'feedbackId', 'body', 'status', 'append', 'isAiCustomer',
      'accountSubjectId', 'category', 'title', 'createdAt',
    ]);
    expect(Object.keys(parsed)).toHaveLength(10);

    const timestamp = String(T0);
    const expectedSignature = `sha256=${createHmac('sha256', SECRET)
      .update(`${timestamp}\nclassroom\n`).update(call.bytes).digest('hex')}`;
    expect(call.init.headers).toMatchObject({
      'Content-Type': 'application/json',
      'X-Site-Feedback-Site': 'classroom',
      'X-Site-Feedback-Timestamp': timestamp,
      'X-Site-Feedback-Signature': expectedSignature,
    });
    expect(call.init.headers['X-Site-Feedback-Signature']).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(feedbackSignature(SECRET, timestamp, call.bytes)).toBe(expectedSignature);
  });

  test('fetch, time and address are injectable', async () => {
    const fetcher = fakeFetch([201]);
    const { endpoint } = makeEndpoint({
      fetcher: fetcher.fetcher,
      now: () => T0 + 5,
      ingestUrl: 'https://ingest.example.test/collect',
    });
    await endpoint.run(request(valid));
    await endpoint.processPending();
    endpoint.stop();
    expect(fetcher.calls[0].url).toBe('https://ingest.example.test/collect');
    expect(fetcher.calls[0].init.headers['X-Site-Feedback-Timestamp']).toBe(String(T0 + 5));
  });
});

describe('feedback forwarding outcomes and retries', () => {
  test.each([200, 201])('HTTP %i marks the feedback sent and removes the written text', async (status) => {
    const fetcher = fakeFetch([status]);
    const { endpoint, store, lines } = makeEndpoint({ fetcher: fetcher.fetcher });
    await endpoint.run(request(valid));
    await endpoint.processPending();
    endpoint.stop();
    expect(fetcher.calls).toHaveLength(1);
    expect(store.json(String(T0))).toEqual({
      id: T0,
      subject: SUBJECT,
      createdAt: new Date(T0).toISOString(),
      status: 'sent',
    });
    expect(lines).toEqual([`[feedback] id=${T0} status=${status}`]);
  });

  test('503 retries with the same number and body, and only time/signature change', async () => {
    let now = T0;
    const fetcher = fakeFetch([503, 200]);
    const { endpoint, store, lines } = makeEndpoint({ fetcher: fetcher.fetcher, now: () => now });
    await endpoint.run(request(valid));
    await endpoint.processPending();
    expect(fetcher.calls).toHaveLength(1);
    const first = fetcher.calls[0];
    const waiting = store.json(String(T0));
    expect(waiting).toMatchObject({ status: 'pending', attempts: 1, nextAttemptAt: T0 + 60_000 });
    expect(waiting.body).toBe('hello there');

    now = T0 + 59_999;
    await endpoint.processPending();
    expect(fetcher.calls).toHaveLength(1);

    now = T0 + 60_000;
    await endpoint.processPending();
    endpoint.stop();
    expect(fetcher.calls).toHaveLength(2);
    const second = fetcher.calls[1];
    expect(second.bytes.equals(first.bytes)).toBe(true);
    expect(second.init.headers['X-Site-Feedback-Timestamp']).toBe(String(T0 + 60_000));
    expect(second.init.headers['X-Site-Feedback-Signature']).not.toBe(first.init.headers['X-Site-Feedback-Signature']);
    const expected = 'sha256=' + createHmac('sha256', SECRET)
      .update(`${T0 + 60_000}\nclassroom\n`).update(second.bytes).digest('hex');
    expect(second.init.headers['X-Site-Feedback-Signature']).toBe(expected);
    expect(store.json(String(T0)).status).toBe('sent');
    expect(lines).toEqual([
      `[feedback] id=${T0} status=503`,
      `[feedback] id=${T0} status=200`,
    ]);
  });

  test('retry delays are 1m, 5m, 30m, then hourly', async () => {
    let now = T0;
    const fetcher = fakeFetch([503]);
    const { endpoint, store } = makeEndpoint({ fetcher: fetcher.fetcher, now: () => now });
    await endpoint.run(request(valid));
    const delays = [60_000, 300_000, 1_800_000, 3_600_000, 3_600_000];
    for (let i = 0; i < delays.length; i += 1) {
      await endpoint.processPending();
      const record = store.json(String(T0));
      expect(record.attempts, `attempt ${i + 1}`).toBe(i + 1);
      expect(record.nextAttemptAt, `delay ${i + 1}`).toBe(now + delays[i]);
      now = record.nextAttemptAt;
    }
    endpoint.stop();
    expect(fetcher.calls).toHaveLength(delays.length);
  });

  test.each([400, 401, 409])('HTTP %i stops immediately with a final failed record', async (status) => {
    const fetcher = fakeFetch([status]);
    const { endpoint, store, lines } = makeEndpoint({ fetcher: fetcher.fetcher });
    await endpoint.run(request(valid));
    await endpoint.processPending();
    await endpoint.processPending();
    endpoint.stop();
    expect(fetcher.calls).toHaveLength(1);
    expect(store.json(String(T0))).toEqual({
      id: T0,
      subject: SUBJECT,
      createdAt: new Date(T0).toISOString(),
      status: 'failed',
      body: 'hello there',
      category: 'bug',
      attempts: 0,
    });
    expect(lines).toEqual([`[feedback] id=${T0} status=${status}`]);
  });

  test('normal processing never resends a failed record even after seven days', async () => {
    let now = T0;
    const fetcher = fakeFetch([401]);
    const { endpoint, store } = makeEndpoint({ fetcher: fetcher.fetcher, now: () => now });
    await endpoint.run(request({ category: 'bug', body: 'rejected text' }));
    await endpoint.processPending();
    expect(fetcher.calls).toHaveLength(1);
    now = T0 + 8 * DAY_MS;
    await endpoint.processPending();
    endpoint.stop();
    expect(fetcher.calls).toHaveLength(1);
    expect(store.json(String(T0))).toEqual({
      id: T0,
      subject: SUBJECT,
      createdAt: new Date(T0).toISOString(),
      status: 'failed',
      body: 'rejected text',
      category: 'bug',
      attempts: 0,
    });
  });

  test('restart resends a failed record with body on 201 once and clears the text', async () => {
    let now = T0;
    const firstFetch = fakeFetch([401]);
    const first = makeEndpoint({ fetcher: firstFetch.fetcher, now: () => now });
    await first.endpoint.run(request(valid));
    await first.endpoint.processPending();
    expect(first.store.json(String(T0))).toMatchObject({
      status: 'failed',
      body: 'hello there',
      category: 'bug',
      attempts: 0,
    });
    first.endpoint.stop();

    now = T0 + 5_000;
    const secondFetch = fakeFetch([201]);
    const second = makeEndpoint({ store: first.store, fetcher: secondFetch.fetcher, now: () => now });
    second.endpoint.start();
    await second.endpoint.processPending();
    second.endpoint.stop();
    expect(secondFetch.calls).toHaveLength(1);
    expect(secondFetch.calls[0].bytes.equals(firstFetch.calls[0].bytes)).toBe(true);
    expect(secondFetch.calls[0].init.headers['X-Site-Feedback-Timestamp']).toBe(String(T0 + 5_000));
    expect(first.store.json(String(T0))).toEqual({
      id: T0,
      subject: SUBJECT,
      createdAt: new Date(T0).toISOString(),
      status: 'sent',
    });
  });

  test('an eight-day-old failed record is retried once at startup and stays failed with text on 503', async () => {
    let now = T0;
    const firstFetch = fakeFetch([401]);
    const first = makeEndpoint({ fetcher: firstFetch.fetcher, now: () => now });
    await first.endpoint.run(request(valid));
    await first.endpoint.processPending();
    expect(first.store.json(String(T0))).toMatchObject({ status: 'failed', body: 'hello there' });
    first.endpoint.stop();

    now = T0 + 8 * DAY_MS;
    const secondFetch = fakeFetch([503]);
    const second = makeEndpoint({ store: first.store, fetcher: secondFetch.fetcher, now: () => now });
    second.endpoint.start();
    await second.endpoint.processPending();
    second.endpoint.stop();
    expect(secondFetch.calls).toHaveLength(1);
    expect(secondFetch.calls[0].bytes.equals(firstFetch.calls[0].bytes)).toBe(true);
    expect(first.store.json(String(T0))).toEqual({
      id: T0,
      subject: SUBJECT,
      createdAt: new Date(T0).toISOString(),
      status: 'failed',
      body: 'hello there',
      category: 'bug',
      attempts: 0,
    });
  });

  test('an eight-day-old failed record is sent once at startup and cleared on 201', async () => {
    let now = T0;
    const firstFetch = fakeFetch([409]);
    const first = makeEndpoint({ fetcher: firstFetch.fetcher, now: () => now });
    await first.endpoint.run(request(valid));
    await first.endpoint.processPending();
    first.endpoint.stop();

    now = T0 + 8 * DAY_MS;
    const secondFetch = fakeFetch([201]);
    const second = makeEndpoint({ store: first.store, fetcher: secondFetch.fetcher, now: () => now });
    second.endpoint.start();
    await second.endpoint.processPending();
    second.endpoint.stop();
    expect(secondFetch.calls).toHaveLength(1);
    expect(secondFetch.calls[0].bytes.equals(firstFetch.calls[0].bytes)).toBe(true);
    expect(first.store.json(String(T0))).toEqual({
      id: T0,
      subject: SUBJECT,
      createdAt: new Date(T0).toISOString(),
      status: 'sent',
    });
  });

  test('a failed record older than thirty days is deleted with its text and not resent', async () => {
    let now = T0;
    const firstFetch = fakeFetch([401]);
    const first = makeEndpoint({ fetcher: firstFetch.fetcher, now: () => now });
    await first.endpoint.run(request(valid));
    await first.endpoint.processPending();
    expect(first.store.json(String(T0)).body).toBe('hello there');

    now = T0 + FEEDBACK_RECORD_RETENTION_MS;
    await first.endpoint.processPending();
    first.endpoint.stop();
    expect(first.store.data.has(String(T0))).toBe(false);
    expect(first.store.keys()).toEqual([]);
    expect(firstFetch.calls).toHaveLength(1);
  });

  test('when saving the result keeps failing, the same opinion is sent once in 59 seconds', async () => {
    let now = T0;
    const store = new FailingUpdateStore();
    const fetcher = fakeFetch([200]);
    const { endpoint } = makeEndpoint({ store, fetcher: fetcher.fetcher, now: () => now });
    await endpoint.run(request(valid));
    await endpoint.processPending();
    expect(fetcher.calls).toHaveLength(1);
    for (const elapsed of [1_000, 10_000, 30_000, 59_000]) {
      now = T0 + elapsed;
      await endpoint.processPending();
      expect(fetcher.calls, `${elapsed}ms`).toHaveLength(1);
    }
    now = T0 + 60_000;
    await endpoint.processPending();
    endpoint.stop();
    expect(fetcher.calls).toHaveLength(2);
  });

  test('the retry timer waits at least 60 seconds before firing', async () => {
    vi.useFakeTimers();
    try {
      let now = T0;
      const store = new FailingUpdateStore();
      const fetcher = fakeFetch([200]);
      const { endpoint } = makeEndpoint({ store, fetcher: fetcher.fetcher, now: () => now });
      await endpoint.run(request(valid));
      await endpoint.processPending();
      await vi.advanceTimersByTimeAsync(0);
      expect(fetcher.calls).toHaveLength(1);

      now = T0 + 60_000;
      await vi.advanceTimersByTimeAsync(0);
      expect(fetcher.calls).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(60_000);
      await endpoint.processPending();
      endpoint.stop();
      expect(fetcher.calls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test('network failure and timeout count as retryable (status 0 logged)', async () => {
    const fetcher = vi.fn(async () => { throw new Error('network down'); }) as unknown as typeof fetch;
    const { endpoint, store, lines } = makeEndpoint({ fetcher });
    await endpoint.run(request(valid));
    await endpoint.processPending();
    endpoint.stop();
    expect(store.json(String(T0))).toMatchObject({ status: 'pending', attempts: 1 });
    expect(lines).toEqual([`[feedback] id=${T0} status=0`]);
  });

  test('timeout aborts the request and schedules a retry', async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn((_url: any, init: any) => new Promise<Response>((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      })) as unknown as typeof fetch;
      const { endpoint, store, lines } = makeEndpoint({ fetcher, now: () => T0 });
      await endpoint.run(request(valid));
      const processing = endpoint.processPending();
      await vi.advanceTimersByTimeAsync(10_000);
      await processing;
      endpoint.stop();
      expect(store.json(String(T0))).toMatchObject({ status: 'pending', attempts: 1 });
      expect(lines).toEqual([`[feedback] id=${T0} status=0`]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('restart sends pending and previously failed attempts once more with the same content', async () => {
    let now = T0;
    const firstFetch = fakeFetch([503]);
    const first = makeEndpoint({ fetcher: firstFetch.fetcher, now: () => now });
    await first.endpoint.run(request(valid));
    await first.endpoint.processPending();
    expect(first.store.json(String(T0))).toMatchObject({ status: 'pending', attempts: 1 });
    first.endpoint.stop();

    now = T0 + 1_000; // earlier than nextAttemptAt: startup resends once anyway
    const secondFetch = fakeFetch([200]);
    const second = makeEndpoint({ store: first.store, fetcher: secondFetch.fetcher, now: () => now });
    second.endpoint.start();
    await second.endpoint.processPending();
    second.endpoint.stop();
    expect(secondFetch.calls).toHaveLength(1);
    expect(secondFetch.calls[0].bytes.equals(firstFetch.calls[0].bytes)).toBe(true);
    expect(secondFetch.calls[0].init.headers['X-Site-Feedback-Timestamp']).toBe(String(T0 + 1_000));
    expect(first.store.json(String(T0)).status).toBe('sent');
  });

  test('after seven days a pending retry becomes failed without another call', async () => {
    let now = T0;
    const fetcher = fakeFetch([503]);
    const { endpoint, store } = makeEndpoint({ fetcher: fetcher.fetcher, now: () => now });
    await endpoint.run(request(valid));
    await endpoint.processPending();
    expect(fetcher.calls).toHaveLength(1);
    now = T0 + FEEDBACK_MAX_AGE_MS;
    await endpoint.processPending();
    endpoint.stop();
    expect(fetcher.calls).toHaveLength(1);
    expect(store.json(String(T0))).toEqual({
      id: T0,
      subject: SUBJECT,
      createdAt: new Date(T0).toISOString(),
      status: 'failed',
      body: 'hello there',
      category: 'bug',
      attempts: 1,
    });
  });

  test('sent and failed records are removed after 30 days', async () => {
    let now = T0;
    const fetcher = fakeFetch([200, 409]);
    const { endpoint, store } = makeEndpoint({ fetcher: fetcher.fetcher, now: () => now });
    await endpoint.run(request({ category: 'bug', body: 'sent one' }));
    await endpoint.processPending();
    now = T0 + 1000;
    await endpoint.run(request({ category: 'bug', body: 'failed one' }));
    await endpoint.processPending();
    expect(store.keys().sort()).toEqual([String(T0), String(T0 + 1000)].sort());

    now = T0 + FEEDBACK_RECORD_RETENTION_MS - 1;
    await endpoint.processPending();
    expect(store.keys()).toHaveLength(2);

    now = T0 + FEEDBACK_RECORD_RETENTION_MS;
    await endpoint.processPending();
    expect(store.data.has(String(T0))).toBe(false);
    expect(store.data.has(String(T0 + 1000))).toBe(true); // created 1000ms later

    now = T0 + 1000 + FEEDBACK_RECORD_RETENTION_MS;
    await endpoint.processPending();
    endpoint.stop();
    expect(store.keys()).toEqual([]);
  });

  test('logs carry only the feedback id and response code', async () => {
    const fetcher = fakeFetch([503, 200]);
    let now = T0;
    const { endpoint, lines } = makeEndpoint({ fetcher: fetcher.fetcher, now: () => now });
    await endpoint.run(request({ category: 'bug', body: 'SECRET-MESSAGE-TEXT' }));
    await endpoint.processPending();
    now = T0 + 60_000;
    await endpoint.processPending();
    endpoint.stop();
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line).toMatch(/^\[feedback\] id=\d+ status=\d+$/);
      expect(line).not.toContain('SECRET-MESSAGE-TEXT');
      expect(line).not.toContain(SUBJECT);
      expect(line).not.toContain(SECRET);
    }
  });
});

describe('feedback server configuration', () => {
  const baseEnv = {
    GC_PROXY_SECRET: SECRET,
    GC_TRIAL_DB: '/tmp/trial.sqlite',
    GEMINI_API_KEY: 'fake',
  };

  test('GC_FEEDBACK_SECRET is optional and never part of the ok check', () => {
    const without = readConfig(baseEnv as any);
    expect(without.ok).toBe(true);
    expect(without.checks).not.toHaveProperty('GC_FEEDBACK_SECRET');
    expect(without.feedbackSecret).toBe('');

    const withSecret = readConfig({ ...baseEnv, GC_FEEDBACK_SECRET: SECRET } as any);
    expect(withSecret.ok).toBe(true);
    expect(withSecret.feedbackSecret).toBe(SECRET);
    expect(withSecret.checks).not.toHaveProperty('GC_FEEDBACK_SECRET');

    const short = readConfig({ ...baseEnv, GC_FEEDBACK_SECRET: 'short' } as any);
    expect(short.ok).toBe(true);
    expect(short.feedbackSecret).toBe('');
  });
});
