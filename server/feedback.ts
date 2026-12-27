// Site feedback: the API server stores each submission first, answers 202 right
// away, and forwards it to the operations centre in the background.
import { createHmac } from 'node:crypto';
import { isSubject, usableSecret } from '../functions/_lib/proof.js';
import type { ApiRequest, ApiResponse, Endpoint } from './handlers';

export const FEEDBACK_STORE = 'gc-feedback';
export const FEEDBACK_INGEST_URL = 'https://chat.padiem.net/api/site-feedback/ingest';
export const FEEDBACK_ALLOWED_HOSTS = ['classroom.padiem.net', 'global-classroom-8ff.pages.dev'] as const;
export const FEEDBACK_CATEGORIES = ['bug', 'inconvenient', 'feature', 'other'] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export const MAX_FEEDBACK_CHARS = 2000;
export const MAX_FEEDBACK_BODY_BYTES = 16 * 1024;
export const FEEDBACK_DAILY_LIMIT = 10;
export const FEEDBACK_TIMEOUT_MS = 10_000;
export const FEEDBACK_RETRY_DELAYS_MS = [60_000, 300_000, 1_800_000] as const;
export const FEEDBACK_RETRY_INTERVAL_MS = 3_600_000;
export const FEEDBACK_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const FEEDBACK_RECORD_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const MAX_TIMER_MS = 2_147_483_647;
const MIN_TIMER_DELAY_MS = 60_000;

export interface FeedbackRecord {
  id: number;
  subject: string;
  createdAt: string;
  status: 'pending' | 'sent' | 'failed';
  body?: string;
  category?: FeedbackCategory;
  attempts?: number;
  nextAttemptAt?: number;
}

export interface FeedbackStore {
  get(key: string, options?: { type: 'json' }): Promise<unknown>;
  setJSON(key: string, value: unknown): Promise<void>;
  list(): Promise<{ blobs: Array<{ key: string }> }>;
  delete(key: string): Promise<void>;
}

export interface FeedbackOptions {
  store: FeedbackStore;
  secret?: string | null;
  now?: () => number;
  fetcher?: typeof fetch;
  ingestUrl?: string;
  logger?: (line: string) => void;
}

export interface FeedbackEndpoint extends Endpoint {
  start(): void;
  stop(): void;
  processPending(options?: { force?: boolean }): Promise<void>;
}

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' };

function jsonResponse(status: number, body: unknown): ApiResponse {
  return { status, headers: { ...JSON_HEADERS }, body: JSON.stringify(body) };
}

function errorResponse(status: number, code: string, error: string): ApiResponse {
  return jsonResponse(status, { error, code });
}

function koreanDate(ms: number): string {
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 10);
}

export function feedbackSignature(secret: string, timestamp: string, body: Uint8Array | string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}\nclassroom\n`).update(body).digest('hex')}`;
}

function parseRecord(value: unknown): FeedbackRecord | null {
  if (!value || typeof value !== 'object') return null;
  const rec = value as Partial<FeedbackRecord>;
  if (typeof rec.id !== 'number' || !Number.isSafeInteger(rec.id)) return null;
  if (typeof rec.subject !== 'string' || !rec.subject) return null;
  if (typeof rec.createdAt !== 'string') return null;
  if (rec.status !== 'pending' && rec.status !== 'sent' && rec.status !== 'failed') return null;
  return rec as FeedbackRecord;
}

function isCategory(value: unknown): value is FeedbackCategory {
  return typeof value === 'string' && (FEEDBACK_CATEGORIES as readonly string[]).includes(value);
}

async function sendWithTimeout(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<number> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      fetcher(url, { ...init, signal: controller.signal }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('feedback_timeout'));
        }, timeoutMs);
        (timer as unknown as { unref?: () => void }).unref?.();
      }),
    ]);
    const status = response.status;
    try { await response.body?.cancel(); } catch { /* body is not needed */ }
    return status;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function createFeedbackEndpoint(options: FeedbackOptions): FeedbackEndpoint {
  const {
    store,
    now = Date.now,
    fetcher = fetch,
    ingestUrl = FEEDBACK_INGEST_URL,
    logger = (line: string) => console.info(line),
  } = options;
  const secret = usableSecret(options.secret);

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let processing = false;
  let activeRun: Promise<void> | null = null;
  let rerun = false;
  let forceQueued = false;
  let storageChain: Promise<unknown> = Promise.resolve();
  const lastAttemptAt = new Map<number, number>();

  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = storageChain.then(fn, fn);
    storageChain = next.then(() => undefined, () => undefined);
    return next;
  }

  async function readAll(): Promise<Array<{ key: string; rec: FeedbackRecord }>> {
    const listed = await store.list();
    const keys = (listed?.blobs ?? []).map((item) => String(item.key));
    const rows = await Promise.all(keys.map(async (key) => {
      try {
        const rec = parseRecord(await store.get(key, { type: 'json' }));
        return rec ? { key, rec } : null;
      } catch {
        return null;
      }
    }));
    return rows.filter((row): row is { key: string; rec: FeedbackRecord } => row !== null);
  }

  async function storeFeedback(
    subject: string,
    category: FeedbackCategory,
    body: string,
  ): Promise<{ status: 'ok'; id: number } | { status: 'limit' }> {
    return serial(async () => {
      const current = now();
      const today = koreanDate(current);
      const rows = await readAll();
      let todayCount = 0;
      let maxId = 0;
      for (const { key, rec } of rows) {
        if (rec.id > maxId) maxId = rec.id;
        if (/^\d+$/.test(key)) {
          const numeric = Number(key);
          if (Number.isSafeInteger(numeric) && numeric > maxId) maxId = numeric;
        }
        const createdMs = Date.parse(rec.createdAt);
        if (rec.subject === subject && Number.isFinite(createdMs) && koreanDate(createdMs) === today) {
          todayCount += 1;
        }
      }
      if (todayCount >= FEEDBACK_DAILY_LIMIT) return { status: 'limit' as const };
      const id = Math.max(Math.trunc(current), maxId + 1);
      const createdAt = new Date(current).toISOString();
      const record: FeedbackRecord = {
        id,
        subject,
        createdAt,
        status: 'pending',
        body,
        category,
        attempts: 0,
        nextAttemptAt: current,
      };
      await store.setJSON(String(id), record);
      return { status: 'ok' as const, id };
    });
  }

  async function finishRecord(id: number, status: 'sent'): Promise<void> {
    await serial(async () => {
      const key = String(id);
      const rec = parseRecord(await store.get(key, { type: 'json' }));
      if (!rec) return;
      // A sent record keeps only the number, account, time and status.
      await store.setJSON(key, { id: rec.id, subject: rec.subject, createdAt: rec.createdAt, status });
    });
  }

  async function finishFailed(rec: FeedbackRecord): Promise<void> {
    await serial(async () => {
      // A rejected or expired record keeps the written text, category and attempts.
      await store.setJSON(String(rec.id), {
        id: rec.id,
        subject: rec.subject,
        createdAt: rec.createdAt,
        status: 'failed',
        body: rec.body,
        category: rec.category,
        attempts: rec.attempts ?? 0,
      });
    });
  }

  async function saveRetry(rec: FeedbackRecord, attempts: number, nextAttemptAt: number): Promise<void> {
    await serial(async () => {
      await store.setJSON(String(rec.id), {
        id: rec.id,
        subject: rec.subject,
        createdAt: rec.createdAt,
        status: 'pending',
        body: rec.body,
        category: rec.category,
        attempts,
        nextAttemptAt,
      });
    });
  }

  async function pruneOldRecords(): Promise<void> {
    await serial(async () => {
      const current = now();
      const rows = await readAll();
      for (const { key, rec } of rows) {
        if (rec.status !== 'sent' && rec.status !== 'failed') continue;
        const createdMs = Date.parse(rec.createdAt);
        if (Number.isFinite(createdMs) && current - createdMs >= FEEDBACK_RECORD_RETENTION_MS) {
          await store.delete(key);
        }
      }
    });
  }

  async function attemptSend(rec: FeedbackRecord, options: { startup?: boolean } = {}): Promise<void> {
    const current = now();
    const createdAtMs = Date.parse(rec.createdAt);
    if (!Number.isFinite(createdAtMs)) {
      await finishFailed(rec);
      return;
    }
    if (typeof rec.body !== 'string' || !isCategory(rec.category)) {
      await finishFailed(rec);
      return;
    }
    if (options.startup) {
      if (current - createdAtMs >= FEEDBACK_RECORD_RETENTION_MS) {
        await finishFailed(rec);
        return;
      }
    } else if (current - createdAtMs >= FEEDBACK_MAX_AGE_MS) {
      await finishFailed(rec);
      return;
    }

    const payload = JSON.stringify({
      event: 'new',
      feedbackId: rec.id,
      body: rec.body,
      status: 'received',
      append: null,
      // Persona (test member) accounts are marked; every other account stays as before.
      isAiCustomer: rec.subject.startsWith('sub_persona_') ? true : null,
      accountSubjectId: rec.subject,
      category: rec.category,
      title: '',
      createdAt: rec.createdAt,
    });
    const bodyBytes = Buffer.from(payload, 'utf8');
    const timestamp = String(current);
    const headers = {
      'Content-Type': 'application/json',
      'X-Site-Feedback-Site': 'classroom',
      'X-Site-Feedback-Timestamp': timestamp,
      'X-Site-Feedback-Signature': feedbackSignature(secret as string, timestamp, bodyBytes),
    };

    let code = 0;
    let thrown = false;
    try {
      code = await sendWithTimeout(fetcher, ingestUrl, {
        method: 'POST',
        headers,
        body: bodyBytes as unknown as BodyInit,
        redirect: 'manual',
      }, FEEDBACK_TIMEOUT_MS);
    } catch {
      thrown = true;
      code = 0;
    }
    logger(`[feedback] id=${rec.id} status=${code}`);

    if (code === 200 || code === 201) {
      await finishRecord(rec.id, 'sent');
      lastAttemptAt.delete(rec.id);
      return;
    }
    if (!thrown && code !== 429 && code < 500) {
      // Any other response (e.g. 3xx, 400, 401, 409) is a final failure.
      await finishFailed(rec);
      return;
    }
    if (current - createdAtMs >= FEEDBACK_MAX_AGE_MS) {
      await finishFailed(rec);
      return;
    }

    const attempts = (rec.attempts ?? 0) + 1;
    const delay = attempts <= FEEDBACK_RETRY_DELAYS_MS.length
      ? FEEDBACK_RETRY_DELAYS_MS[attempts - 1]
      : FEEDBACK_RETRY_INTERVAL_MS;
    const nextAttemptAt = Math.min(current + delay, createdAtMs + FEEDBACK_MAX_AGE_MS);
    await saveRetry(rec, attempts, nextAttemptAt);
  }

  async function runDue(force: boolean): Promise<void> {
    await pruneOldRecords();
    const rows = await serial(async () => readAll());
    for (const { rec } of rows) {
      if (stopped) break;
      const current = now();
      const createdAtMs = Date.parse(rec.createdAt);
      if (force) {
        const eligible = rec.status === 'pending'
          || (rec.status === 'failed' && typeof rec.body === 'string');
        if (!eligible) continue;
        if (!Number.isFinite(createdAtMs) || current - createdAtMs >= FEEDBACK_RECORD_RETENTION_MS) {
          await finishFailed(rec);
          continue;
        }
      } else {
        if (rec.status !== 'pending') continue;
        if (!Number.isFinite(createdAtMs) || current - createdAtMs >= FEEDBACK_MAX_AGE_MS) {
          await finishFailed(rec);
          continue;
        }
        if ((rec.nextAttemptAt ?? 0) > current) continue;
      }
      const last = lastAttemptAt.get(rec.id);
      if (last !== undefined && current - last < MIN_TIMER_DELAY_MS) continue;
      lastAttemptAt.set(rec.id, current);
      try {
        await attemptSend(rec, { startup: force });
      } catch {
        // Storage failures must not stop other queued feedback from being handled.
      }
    }
  }

  function scheduleNextTimer(): void {
    if (!secret || stopped) return;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    void (async () => {
      try {
        const rows = await serial(async () => readAll());
        if (stopped) return;
        const current = now();
        let next: number | null = null;
        for (const { rec } of rows) {
          const createdMs = Date.parse(rec.createdAt);
          if (rec.status === 'pending') {
            const due = rec.nextAttemptAt ?? current;
            const expiry = Number.isFinite(createdMs) ? createdMs + FEEDBACK_MAX_AGE_MS : current;
            const at = Math.min(due, expiry);
            if (next === null || at < next) next = at;
          } else if (Number.isFinite(createdMs)) {
            const at = createdMs + FEEDBACK_RECORD_RETENTION_MS;
            if (next === null || at < next) next = at;
          }
        }
        if (next === null || stopped) return;
        timer = setTimeout(() => {
          timer = null;
          void processPending();
        }, Math.min(Math.max(MIN_TIMER_DELAY_MS, next - now()), MAX_TIMER_MS));
        (timer as unknown as { unref?: () => void }).unref?.();
      } catch {
        // A lost timer only delays cleanup/retry; the next trigger reschedules it.
      }
    })();
  }

  function processPending(opts: { force?: boolean } = {}): Promise<void> {
    if (!secret || stopped) return Promise.resolve();
    if (processing && activeRun) {
      rerun = true;
      if (opts.force) forceQueued = true;
      return activeRun;
    }
    const run = (async () => {
      processing = true;
      let currentForce = Boolean(opts.force);
      try {
        do {
          rerun = false;
          await runDue(currentForce || forceQueued);
          currentForce = false;
          forceQueued = false;
        } while (rerun && !stopped);
      } finally {
        processing = false;
        activeRun = null;
        scheduleNextTimer();
      }
    })();
    activeRun = run;
    return run;
  }

  async function run(request: ApiRequest): Promise<ApiResponse> {
    if (!secret) return errorResponse(503, 'feedback_unavailable', '의견 보내기를 사용할 수 없습니다.');
    if (!(FEEDBACK_ALLOWED_HOSTS as readonly string[]).includes(request.clientHost)) {
      return errorResponse(503, 'feedback_unavailable', '의견 보내기를 사용할 수 없습니다.');
    }
    const subject = request.subject;
    if (!subject || !isSubject(subject)) {
      return errorResponse(401, 'login_required', '로그인이 필요합니다.');
    }
    if (request.body.length > MAX_FEEDBACK_BODY_BYTES) {
      return errorResponse(413, 'request_too_large', '요청 본문이 너무 큽니다.');
    }
    let parsed: any;
    try {
      parsed = JSON.parse(request.body.toString('utf8'));
    } catch {
      return errorResponse(400, 'invalid_feedback', '의견 내용을 확인해 주세요.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return errorResponse(400, 'invalid_feedback', '의견 내용을 확인해 주세요.');
    }
    const keys = Object.keys(parsed);
    if (keys.length !== 2
      || !Object.prototype.hasOwnProperty.call(parsed, 'category')
      || !Object.prototype.hasOwnProperty.call(parsed, 'body')) {
      return errorResponse(400, 'invalid_feedback', '의견 내용을 확인해 주세요.');
    }
    if (!isCategory(parsed.category) || typeof parsed.body !== 'string') {
      return errorResponse(400, 'invalid_feedback', '의견 내용을 확인해 주세요.');
    }
    const body = parsed.body.trim();
    if (body.length < 1 || body.length > MAX_FEEDBACK_CHARS) {
      return errorResponse(400, 'invalid_feedback', '의견 내용을 확인해 주세요.');
    }

    const saved = await storeFeedback(subject, parsed.category, body);
    if (saved.status === 'limit') {
      return errorResponse(429, 'feedback_daily_limit', '오늘은 더 보낼 수 없습니다. 내일 다시 보내 주세요.');
    }
    queueMicrotask(() => { void processPending().catch(() => {}); });
    return jsonResponse(202, { ok: true });
  }

  function start(): void {
    stopped = false;
    if (!secret) return;
    void processPending({ force: true }).catch(() => {});
  }

  function stop(): void {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  return { run, start, stop, processPending };
}
