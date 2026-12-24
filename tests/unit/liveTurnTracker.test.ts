import { describe, expect, test } from 'vitest';
import { createLiveTurnTracker, type LiveTurnMessage } from '../../utils/liveTranscriptTurn';

/** Feeds the messages in order and collects what the hook would act on. */
function run(...messages: LiveTurnMessage[]) {
  const tracker = createLiveTurnTracker();
  const results = messages.map((message) => tracker.receive(message));
  return {
    commits: results.flatMap((result) => result.commit ?? []),
    recoveries: results.filter((result) => result.recover).length,
    last: results.at(-1)!,
  };
}

describe('normal-mode turn boundary', () => {
  test.each<[string, LiveTurnMessage[]]>([
    ['finished only', [{ text: 'hello', finished: true }]],
    ['turnComplete only', [{ text: 'hello' }, { turnComplete: true }]],
    ['generationComplete only', [{ text: 'hello' }, { generationComplete: true }]],
    ['generationComplete then turnComplete', [{ text: 'hello' }, { generationComplete: true }, { turnComplete: true }]],
    ['both in one message', [{ text: 'hello' }, { generationComplete: true, turnComplete: true }]],
    ['finished then turnComplete', [{ text: 'hello', finished: true }, { turnComplete: true }]],
    ['finished, generationComplete, turnComplete', [{ text: 'hello', finished: true }, { generationComplete: true }, { turnComplete: true }]],
    ['everything in one message', [{ text: 'hello', finished: true, generationComplete: true, turnComplete: true }]],
  ])('%s: one commit and no recovery', (_name, messages) => {
    const { commits, recoveries } = run(...messages);
    expect(commits).toEqual(['hello']);
    expect(recoveries).toBe(0);
  });

  test.each<[string, LiveTurnMessage[]]>([
    ['turnComplete', [{ turnComplete: true }]],
    ['generationComplete', [{ generationComplete: true }]],
    ['generationComplete then turnComplete', [{ generationComplete: true }, { turnComplete: true }]],
    ['blank text', [{ text: '  ' }, { generationComplete: true }, { turnComplete: true }]],
  ])('an empty turn ended by %s is recovered once', (_name, messages) => {
    const { commits, recoveries } = run(...messages);
    expect(commits).toEqual([]);
    expect(recoveries).toBe(1);
  });

  test('consecutive utterances stay separate rows', () => {
    const { commits, recoveries } = run(
      { text: 'one' }, { generationComplete: true },
      { text: 'two' }, { generationComplete: true }, { turnComplete: true },
      { text: 'three' }, { turnComplete: true },
      { text: 'three' }, { generationComplete: true },
    );
    expect(commits).toEqual(['one', 'two', 'three', 'three']);
    expect(recoveries).toBe(0);
  });

  test('a late turnComplete keeps the audio already buffered for the next utterance', () => {
    const { last } = run({ text: 'one' }, { generationComplete: true }, { turnComplete: true });
    expect(last).toEqual({ transcript: null, commit: null, clearAudio: false, recover: false });
  });

  test('partial text is reported but not committed before a boundary', () => {
    const { commits, last } = run({ text: 'hel' }, { text: 'lo' });
    expect(commits).toEqual([]);
    expect(last.transcript).toBe('hello');
  });

  test('reset forgets the open turn and a pending second boundary', () => {
    const tracker = createLiveTurnTracker();
    tracker.receive({ text: 'old' });
    tracker.receive({ generationComplete: true });
    tracker.reset();
    expect(tracker.receive({ turnComplete: true }).recover).toBe(true);
  });
});
