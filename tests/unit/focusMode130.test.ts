import { TRANSLATIONS } from '../../constants';
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const readSource = (relativePath: string): string =>
  readFileSync(path.join(ROOT, relativePath), 'utf8');

describe('#130 interview focus mode wiring', () => {
  test('focus state starts off and is never persisted', () => {
    const appSource = readSource('App.tsx');
    expect(appSource).toMatch(/\[isFocusMode, setIsFocusMode\] = useState\(false\)/);
    expect(appSource).not.toContain('localStorage.setItem(\'global-classroom-focus');
    expect(appSource).not.toMatch(/localStorage[^\n]*[Ff]ocus/);
  });

  test('chrome (header incl. service tabs/tools, language card) hides only in interview focus', () => {
    const appSource = readSource('App.tsx');
    expect(appSource).toContain('const interviewChromeHidden = interviewMode && isFocusMode;');
    expect(appSource.match(/\{!interviewChromeHidden && \(/g)).toHaveLength(2);
    expect(appSource).toContain('focusMode={interviewMode && isFocusMode}');
  });

  test('desktop Esc exits focus mode', () => {
    const appSource = readSource('App.tsx');
    expect(appSource).toContain("event.key !== 'Escape'");
    expect(appSource).toContain('setIsFocusMode(false)');
  });

  test('no Fullscreen API anywhere in the focus implementation', () => {
    for (const file of ['App.tsx', 'components/ConversationList.tsx', 'components/AppHeader.tsx', 'components/LanguageSelector.tsx']) {
      expect(readSource(file), file).not.toContain('requestFullscreen');
      expect(readSource(file), file).not.toContain('document.fullscreen');
    }
  });

  test('floating toggle lives in the conversation, hides only the bar, keeps follow deps', () => {
    const listSource = readSource('components/ConversationList.tsx');
    expect(listSource).toContain('interview-focus-toggle');
    expect(listSource).toContain('aria-pressed={focusMode}');
    // ko/en accessibility labels for both states.
    expect(listSource).toContain('focusMode ? t.screen.cardExitFocus : t.screen.cardEnterFocus');
    expect(TRANSLATIONS.ko.screen.cardEnterFocus).toBe('집중 모드 켜기');
    expect(TRANSLATIONS.ko.screen.cardExitFocus).toBe('집중 모드 끄기');
    expect(TRANSLATIONS.en.screen.cardEnterFocus).toBe('Enter focus mode');
    expect(TRANSLATIONS.en.screen.cardExitFocus).toBe('Exit focus mode');
    // The auto-expand bar hides in focus mode; its state/logic do not change.
    expect(listSource).toContain('interviewMode && !focusMode && onAnswerAutoExpandChange');
    // Height-only change re-pins a following pane via the follow effect deps.
    expect(listSource).toContain('answerAutoExpand, focusMode]');
  });
});
