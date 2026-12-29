/**
 * #188 — the classroom microphone keeps going on a long talk and keeps the tail
 * of the sentence when it stops.
 *
 * No network and no real provider: the Live session comes from
 * `window.ai_client.live.connect`, the microphone capture and the clock are
 * replaced by small doubles.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const reactRuntime = vi.hoisted(() => {
  let hookIndex = 0;
  const refSlots: Array<{ current: unknown }> = [];
  const stateSlots: unknown[] = [];
  return {
    useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
      const index = hookIndex++;
      if (!(index in stateSlots)) {
        stateSlots[index] = typeof initial === 'function' ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        const prev = stateSlots[index] as T;
        stateSlots[index] = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
      };
      return [stateSlots[index] as T, setState];
    },
    useRef<T>(initial: T) {
      const index = hookIndex++;
      if (!(index in refSlots)) refSlots[index] = { current: initial };
      return refSlots[index] as { current: T };
    },
    useCallback<T>(fn: T, _deps: unknown[]) {
      hookIndex++;
      return fn;
    },
    rewind() { hookIndex = 0; },
    reset() {
      hookIndex = 0;
      refSlots.length = 0;
      stateSlots.length = 0;
    },
  };
});

vi.mock('react', () => ({
  useState: reactRuntime.useState,
  useRef: reactRuntime.useRef,
  useCallback: reactRuntime.useCallback,
}));

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {},
  Modality: { TEXT: 'TEXT' },
}));

const capture = vi.hoisted(() => ({
  calls: 0,
  streamStops: 0,
  processor: null as null | { onaudioprocess: null | ((e: any) => void); connect: () => void; disconnect: () => void },
}));

vi.mock('../../utils/inputSource', () => ({
  captureAudioInput: async () => {
    capture.calls += 1;
    return {
      stream: { getTracks: () => [{ stop: () => { capture.streamStops += 1; } }] },
      stop: () => { capture.streamStops += 1; capture.processor = null; },
    };
  },
}));

import { useGeminiLive } from '../../hooks/useGeminiLive';
import { LIVE_TAIL_FLUSH_DRAIN_MS, LIVE_SESSION_ROTATE_MS } from '../../utils/liveTranscriptTurn';

type Timer = { id: number; fn: () => void; ms: number; cleared: boolean };
let timers: Timer[] = [];
let nextTimerId = 1;

const net = { sessions: [] as any[], connectCalls: 0, failNext: 0, tokenCalls: 0, holdOpen: false };
let finals: string[] = [];
let interims: string[] = [];

function makeSession(options: any) {
  const session: any = {
    frames: [] as string[],
    endSignals: 0,
    closed: false,
    callbacks: options.callbacks,
    sendRealtimeInput(input: any) {
      if (input?.audioStreamEnd) {
        session.endSignals += 1;
        return;
      }
      session.frames.push(String(input?.media?.data ?? ''));
    },
    close() { session.closed = true; },
    interim(text: string) {
      session.callbacks.onmessage({ serverContent: { interimInputTranscription: { text } } });
    },
    final(text: string, finished = true) {
      session.callbacks.onmessage({ serverContent: { inputTranscription: { text, finished }, turnComplete: true } });
    },
    closeByProvider(reason: unknown) {
      session.callbacks.onclose(reason);
    },
  };
  return session;
}

function installWindow() {
  timers = [];
  nextTimerId = 1;
  (globalThis as any).window = {
    setTimeout: (fn: () => void, ms: number) => {
      const id = nextTimerId++;
      timers.push({ id, fn, ms: Number(ms), cleared: false });
      return id;
    },
    clearTimeout: (id: number) => { const t = timers.find((x) => x.id === id); if (t) t.cleared = true; },
    AudioContext: class {
      sampleRate = 16000;
      destination = {};
      async resume() {}
      async close() {}
      createMediaStreamSource() { return { connect: () => {}, disconnect: () => {} }; }
      createAnalyser() {
        return { fftSize: 256, frequencyBinCount: 128, connect: () => {}, disconnect: () => {}, getByteFrequencyData: () => {} };
      }
      createScriptProcessor() {
        const processor = { onaudioprocess: null as any, connect: () => {}, disconnect: () => {} };
        capture.processor = processor;
        return processor;
      }
    },
    SpeechRecognition: undefined,
    ai_client: {
      live: {
        connect: async (options: any) => {
          net.connectCalls += 1;
          if (net.failNext > 0) {
            net.failNext -= 1;
            throw new Error('connect refused');
          }
          const session = makeSession(options);
          net.sessions.push(session);
          if (!net.holdOpen) setTimeout(() => session.callbacks.onopen?.({}), 0);
          return session;
        },
      },
    },
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { language: 'ko-KR', mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] }) } },
  });
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
async function flush(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) await settle();
}
async function until(cond: () => boolean, rounds = 3000) {
  for (let i = 0; i < rounds && !cond(); i += 1) await settle();
}

async function fireTimers(ms?: number) {
  for (const timer of timers.slice()) {
    if (timer.cleared) continue;
    if (ms !== undefined && timer.ms !== ms) continue;
    timer.cleared = true;
    timer.fn();
    await flush(8);
  }
}

function renderHook() {
  let current: any;
  const run = () => {
    reactRuntime.rewind();
    current = useGeminiLive({
      t: { speechSwitching: 'switching', speechBrowserActive: 'browser' } as any,
      langInput: { code: 'ko', name: '한국어' } as any,
      onTranscriptReceived: (text: string, isFinal: boolean) => {
        if (isFinal) finals.push(text);
        else interims.push(text);
      },
      onAudioReceived: () => {},
      postApi: (async () => {
        net.tokenCalls += 1;
        return { token: 'token' };
      }) as any,
      settings: { recordOriginalEnabled: false, audioInputMode: 'mic' },
    });
    return current;
  };
  run();
  return { get current() { return current; }, rerun: run };
}

async function startMic() {
  const hook = renderHook();
  await hook.current.connectToGemini();
  await until(() => Boolean(capture.processor));
  await flush(2);
  hook.rerun();
  expect(net.sessions).toHaveLength(1);
  return hook;
}

const pushFrame = (marker: string) => {
  const samples = new Float32Array(1024);
  samples[0] = marker.charCodeAt(0) / 32768;
  capture.processor?.onaudioprocess?.({ inputBuffer: { getChannelData: () => samples } });
};

const wait = () => new Promise((resolve) => setTimeout(resolve, 30));
const part = (session: any, text: string) =>
  session.callbacks.onmessage({ serverContent: { inputTranscription: { text } } });

const rotationTimers = () => timers.filter((t) => !t.cleared && t.ms === LIVE_SESSION_ROTATE_MS);

async function rotate() {
  const before = net.sessions.length;
  await fireTimers(LIVE_SESSION_ROTATE_MS);
  await until(() => net.sessions.length > before && rotationTimers().length === 1);
}

beforeEach(() => {
  reactRuntime.reset();
  net.sessions = [];
  net.connectCalls = 0;
  net.failNext = 0;
  net.tokenCalls = 0;
  net.holdOpen = false;
  finals = [];
  interims = [];
  capture.calls = 0;
  capture.streamStops = 0;
  capture.processor = null;
  installWindow();
});

afterEach(() => {
  delete (globalThis as any).window;
});

describe('#188 classroom microphone', () => {
  test('turning the mic off commits the interim text and the tail as one row', async () => {
    const hook = await startMic();
    const session = net.sessions[0];
    part(session, '오늘 수업은');
    hook.current.toggleMic();
    hook.rerun();
    expect(session.endSignals).toBe(1);
    expect(hook.current.isMicOn).toBe(false);
    session.final('재미있었어요.');
    await settle();
    expect(finals).toEqual(['오늘 수업은재미있었어요.']);
    expect(finals).toHaveLength(1);
    expect(session.closed).toBe(true);
    expect(capture.streamStops).toBeGreaterThan(0);
  });

  test('without a tail the interim text is committed when the drain deadline passes', async () => {
    const hook = await startMic();
    const session = net.sessions[0];
    session.interim('앞부분만');
    hook.current.toggleMic();
    hook.rerun();
    await fireTimers(LIVE_TAIL_FLUSH_DRAIN_MS);
    expect(finals).toEqual(['앞부분만']);
    expect(session.closed).toBe(true);
  });

  test('an already committed turn is not committed a second time', async () => {
    const hook = await startMic();
    const session = net.sessions[0];
    session.final('한 번만');
    await settle();
    expect(finals).toEqual(['한 번만']);
    hook.current.toggleMic();
    hook.rerun();
    await fireTimers(LIVE_TAIL_FLUSH_DRAIN_MS);
    expect(finals).toEqual(['한 번만']);
  });

  test('turning the mic back on settles the old words first and keeps the new ones apart', async () => {
    const hook = await startMic();
    const first = net.sessions[0];
    first.interim('첫 말');
    hook.current.toggleMic();
    hook.rerun();
    hook.current.toggleMic();
    hook.rerun();
    await settle();
    expect(finals).toEqual(['첫 말']);
    expect(net.sessions).toHaveLength(2);
    const second = net.sessions[1];
    first.final(' 늦게 온 글');
    second.final('새 말');
    await settle();
    expect(finals).toEqual(['첫 말', ' 새 말'.trim()].map((t) => t.trim()));
  });

  test('closing for a new conversation commits nothing', async () => {
    const hook = await startMic();
    const session = net.sessions[0];
    session.interim('새 대화로 가면 버려지는 말');
    hook.current.stopMicHard();
    session.final('늦은 끝말');
    await fireTimers(LIVE_TAIL_FLUSH_DRAIN_MS);
    expect(finals).toEqual([]);
    expect(session.closed).toBe(true);
  });

  test('after the rotation time a new session opens and the gap audio arrives in order', async () => {
    const hook = await startMic();
    const first = net.sessions[0];
    expect(rotationTimers()).toHaveLength(1);
    part(first, '앞 문장');
    pushFrame('a');
    await fireTimers(LIVE_SESSION_ROTATE_MS);
    await until(() => net.sessions.length === 2);
    await until(() => rotationTimers().length === 1);
    pushFrame('b');
    pushFrame('c');
    await flush(2);
    expect(net.sessions).toHaveLength(2);
    const second = net.sessions[1];
    expect(second.frames.length).toBeGreaterThanOrEqual(2);
    const gap = second.frames.slice(-2);
    expect(gap[0]).not.toBe(gap[1]);
    expect(hook.current.isMicOn).toBe(true);
    expect(capture.calls).toBe(1);
    first.final('뒷 문장');
    await settle();
    expect(finals).toEqual(['앞 문장뒷 문장']);
  });

  test('three rotations in a long talk leave one open session and one rotation timer', async () => {
    await startMic();
    for (let i = 0; i < 3; i += 1) {
      const before = net.sessions.length;
      await fireTimers(LIVE_SESSION_ROTATE_MS);
      await until(() => net.sessions.length > before);
      await until(() => rotationTimers().length === 1);
    }
    expect(net.sessions).toHaveLength(4);
    await fireTimers(LIVE_TAIL_FLUSH_DRAIN_MS);
    const open = net.sessions.filter((s) => !s.closed);
    expect(open).toHaveLength(1);
    expect(rotationTimers()).toHaveLength(1);
    expect(capture.calls).toBe(1);
  });

  test('a failed reconnect is tried once more and then falls back', async () => {
    await startMic();
    net.failNext = 2;
    const session = net.sessions[0];
    session.closeByProvider(new Error('network'));
    await flush(10);
    expect(net.connectCalls).toBe(3); // initial + 2 attempts
    expect(net.sessions).toHaveLength(1);
  });

  test('a quota close does not reconnect', async () => {
    await startMic();
    const session = net.sessions[0];
    session.closeByProvider({ status: 429 });
    await settle();
    await settle();
    expect(net.connectCalls).toBe(1);
  });

  test('a close right after a reconnect falls back instead of reconnecting again', async () => {
    await startMic();
    net.sessions[0].closeByProvider(new Error('network'));
    await until(() => net.sessions.length === 2 && rotationTimers().length === 1);
    await wait();
    net.sessions[1].closeByProvider(new Error('network'));
    await wait();
    expect(net.connectCalls).toBe(2);
  });

  test('words of the new session survive the old tail settling', async () => {
    await startMic();
    part(net.sessions[0], '앞 문장');
    await rotate();
    part(net.sessions[1], '새 문장 앞');
    await fireTimers(LIVE_TAIL_FLUSH_DRAIN_MS);
    net.sessions[1].final(' 새 문장 뒤');
    await settle();
    expect(finals).toEqual(['앞 문장', '새 문장 앞 새 문장 뒤']);
  });

  test('rows keep their order when the new session finishes first', async () => {
    await startMic();
    part(net.sessions[0], '앞 문장');
    await rotate();
    net.sessions[1].final('새 문장');
    await fireTimers(LIVE_TAIL_FLUSH_DRAIN_MS);
    expect(finals).toEqual(['앞 문장', '새 문장']);
  });

  test('the mic can be turned on again after being turned off while connecting', async () => {
    net.holdOpen = true;
    const hook = renderHook();
    void hook.current.connectToGemini();
    await until(() => net.sessions.length === 1);
    hook.rerun();
    hook.current.toggleMic();
    hook.rerun();
    net.sessions[0].callbacks.onopen({});
    await flush();
    net.holdOpen = false;
    hook.current.toggleMic();
    await wait();
    hook.rerun();
    expect(net.connectCalls).toBe(2);
    expect(hook.current.isMicOn).toBe(true);
  });

  test('a first connection closed before it opens falls back', async () => {
    let recognitions = 0;
    (globalThis as any).window.SpeechRecognition = class { start() { recognitions += 1; } stop() {} };
    net.holdOpen = true;
    const hook = renderHook();
    void hook.current.connectToGemini();
    await until(() => net.sessions.length === 1);
    net.sessions[0].closeByProvider(new Error('network'));
    await wait();
    expect(recognitions).toBe(1);
  });

  test('a replacement closed before it opens is tried once more', async () => {
    await startMic();
    net.holdOpen = true;
    await fireTimers(LIVE_SESSION_ROTATE_MS);
    await until(() => net.sessions.length === 2);
    net.holdOpen = false;
    net.sessions[1].closeByProvider(new Error('network'));
    await until(() => rotationTimers().length === 1);
    expect(net.connectCalls).toBe(3);
  });

  test('turning the mic off and on during a rotation leaves one session', async () => {
    const hook = await startMic();
    net.holdOpen = true;
    await fireTimers(LIVE_SESSION_ROTATE_MS);
    await until(() => net.sessions.length === 2);
    hook.current.toggleMic();
    hook.rerun();
    net.holdOpen = false;
    hook.current.toggleMic();
    await flush();
    net.sessions[1].callbacks.onopen({});
    await wait();
    await fireTimers(LIVE_TAIL_FLUSH_DRAIN_MS);
    expect(net.sessions.filter((session) => !session.closed)).toHaveLength(1);
    expect(rotationTimers()).toHaveLength(1);
  });

  test.each([
    ['a quota close', { status: 429 }, 0],
    ['two failed reconnects', new Error('network'), 2],
  ])('%s keeps the words already on screen', async (_name, reason, failures) => {
    await startMic();
    net.sessions[0].interim('하던 말');
    net.failNext = failures as number;
    net.sessions[0].closeByProvider(reason);
    await flush(20);
    expect(finals).toEqual(['하던 말']);
  });
});

describe('#191 classroom microphone tail overlap', () => {
  test('interim before stop is replaced by the confirmed tail', async () => {
    const hook = await startMic();
    const session = net.sessions[0];
    session.interim('89번');
    hook.current.toggleMic();
    hook.rerun();
    session.final('여든아홉 번 문장');
    await settle();
    expect(finals).toEqual(['여든아홉 번 문장']);
  });

  test('interim after stop is replaced by the confirmed tail', async () => {
    const hook = await startMic();
    const session = net.sessions[0];
    hook.current.toggleMic();
    hook.rerun();
    session.interim('89번');
    session.final('여든아홉 번 문장');
    await settle();
    expect(finals).toEqual(['여든아홉 번 문장']);
  });

  test('a confirmed part and the final tail join as one row', async () => {
    const hook = await startMic();
    const session = net.sessions[0];
    part(session, '오늘 수업은');
    hook.current.toggleMic();
    hook.rerun();
    session.final(' 재미있었어요.');
    await settle();
    expect(finals).toEqual(['오늘 수업은 재미있었어요.']);
  });

  test('the final tail replaces interim after a confirmed part', async () => {
    const hook = await startMic();
    const session = net.sessions[0];
    part(session, '앞말 ');
    session.interim('89번');
    hook.current.toggleMic();
    hook.rerun();
    session.final('여든아홉 번');
    await settle();
    expect(finals).toEqual(['앞말 여든아홉 번']);
  });

  test('when only interim arrived the last interim is committed', async () => {
    const hook = await startMic();
    const session = net.sessions[0];
    session.interim('앞말');
    session.interim('마지막 임시');
    hook.current.toggleMic();
    hook.rerun();
    await fireTimers(LIVE_TAIL_FLUSH_DRAIN_MS);
    expect(finals).toEqual(['마지막 임시']);
  });

  test('a confirmed part and interim after stop both survive', async () => {
    const hook = await startMic();
    const session = net.sessions[0];
    part(session, '앞말 ');
    hook.current.toggleMic();
    hook.rerun();
    session.interim('뒷말');
    await fireTimers(LIVE_TAIL_FLUSH_DRAIN_MS);
    expect(finals).toEqual(['앞말 뒷말']);
  });

  test('rotation replaces interim with the confirmed tail just like stopping', async () => {
    await startMic();
    const first = net.sessions[0];
    first.interim('89번');
    await rotate();
    first.final('여든아홉 번 문장');
    await settle();
    expect(finals).toEqual(['여든아홉 번 문장']);
  });

  test('an interim already replaced by a confirmed part does not come back', async () => {
    const hook = await startMic();
    const session = net.sessions[0];
    session.interim('89번');
    part(session, '여든아홉 번');
    hook.current.toggleMic();
    hook.rerun();
    await fireTimers(LIVE_TAIL_FLUSH_DRAIN_MS);
    expect(finals).toEqual(['여든아홉 번']);
  });

  test('an interim that follows a confirmed part is kept when nothing final arrives', async () => {
    await startMic();
    const session = net.sessions[0];
    session.interim('89번');
    part(session, '여든아홉 번');
    session.interim(' 문장');
    session.closeByProvider({ status: 429 });
    await flush();
    expect(finals).toEqual(['여든아홉 번 문장']);
  });
});
