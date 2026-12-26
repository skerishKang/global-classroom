import { describe, expect, test, vi } from 'vitest';
import { classifyInterviewIssue, interviewRequestError, reportInterviewIssue } from '../../utils/interviewIssue';
import {
  SystemAudioCanceledError,
  SystemAudioUnavailableError,
  SystemAudioUnsupportedError,
} from '../../utils/inputSource';

describe('인터뷰 소리 입력 오류', () => {
  test('같은 권한 오류라도 마이크와 화면 공유는 안내가 다르다', () => {
    const denied = new DOMException('fixture', 'NotAllowedError');
    expect(classifyInterviewIssue(denied, 'mic')).toBe('interviewMicDenied');
    expect(classifyInterviewIssue(denied, 'system')).toBe('interviewShareCanceled');
    // 둘 다: 화면 공유 거부는 입력 모듈에서 이미 별도 예외로 감쌌다.
    expect(classifyInterviewIssue(new SystemAudioCanceledError(), 'both')).toBe('interviewShareCanceled');
    expect(classifyInterviewIssue(denied, 'both')).toBe('interviewMicDenied');
  });

  test('마이크 부재, 공유 미지원, 소리 없는 공유를 구별한다', () => {
    expect(classifyInterviewIssue(new DOMException('fixture', 'NotFoundError'), 'mic')).toBe('interviewNoInput');
    expect(classifyInterviewIssue(new SystemAudioUnsupportedError(), 'system')).toBe('interviewShareUnsupported');
    expect(classifyInterviewIssue(new SystemAudioUnavailableError(), 'both')).toBe('interviewShareNoAudio');
    expect(classifyInterviewIssue({ name: 'AbortError' }, 'system')).toBe('interviewShareCanceled');
    expect(classifyInterviewIssue({ name: 'NotFoundError' }, 'system')).toBe('interviewShareUnavailable');
  });

  test('대체 음성 인식 오류도 코드로만 분류한다', () => {
    expect(classifyInterviewIssue({ error: 'not-allowed' }, 'mic')).toBe('interviewMicDenied');
    expect(classifyInterviewIssue({ error: 'audio-capture' }, 'mic')).toBe('interviewNoInput');
    expect(classifyInterviewIssue({ error: 'network' }, 'mic')).toBe('interviewConnection');
    expect(classifyInterviewIssue(new Error('NotAllowedError: 429'), 'mic')).toBe('interviewOther');
  });

  test('연결 중 실패와 원인 미상의 오류를 구별한다', () => {
    expect(classifyInterviewIssue(new TypeError('fixture'), 'connect')).toBe('interviewConnection');
    expect(classifyInterviewIssue({ name: 'NetworkError' })).toBe('interviewConnection');
    expect(classifyInterviewIssue({ status: 429 }, 'connect')).toBe('interviewLimit');
    expect(classifyInterviewIssue(new TypeError('fixture'))).toBe('interviewOther');
    expect(classifyInterviewIssue(null)).toBe('interviewOther');
  });
});

describe('인터뷰 요청 오류', () => {
  function issue(status: number, body: unknown, headers?: HeadersInit, endpoint: 'live-token' | 'transcribe' = 'live-token') {
    const error = interviewRequestError(endpoint, new Response(null, { status, headers }), body);
    return classifyInterviewIssue(error, 'connect');
  }

  test('응답 문구가 다르거나 본문을 읽을 수 없어도 429는 한도 안내를 유지한다', () => {
    expect(issue(429, { error: 'quota_fixture' })).toBe('interviewLimit');
    expect(issue(429, null)).toBe('interviewLimit');
    expect(issue(429, { code: 'rate_limited' }, { 'Retry-After': '20' }, 'transcribe')).toBe('interviewLimit');
    expect(issue(429, { code: 'trial_exhausted' })).toBe('interviewTrialLimit');
    expect(issue(429, {}, { 'X-Trial-Remaining': '0' })).toBe('interviewTrialLimit');
    expect(issue(502, {}, { 'x-trial-remaining': '0' })).toBe('interviewConnection');
  });

  test('키 미설정 응답은 경로별로 구별하며 프록시 장애나 재시도 응답과 혼동하지 않는다', () => {
    expect(issue(503, { error: 'API 키가 설정되지 않았습니다.' })).toBe('interviewKeyMissing');
    expect(issue(500, { error: 'fixture' }, {}, 'transcribe')).toBe('interviewKeyMissing');
    expect(issue(500, { code: 'internal_error', error: 'fixture' }, {}, 'transcribe')).toBe('interviewOther');
    expect(issue(503, { code: 'api_not_configured', error: 'fixture' })).toBe('interviewConnection');
    expect(issue(503, { error: 'fixture' }, { 'retry-after': '20' })).toBe('interviewConnection');
    expect(issue(503, null)).toBe('interviewConnection');
    expect(issue(504, { code: 'upstream_timeout' })).toBe('interviewConnection');
    expect(issue(502, { code: 'upstream_unreachable' })).toBe('interviewConnection');
    expect(issue(403, { code: 'proxy_proof_required' })).toBe('interviewOther');
  });

  test('알 수 없는 코드나 본문은 오류 객체에 남기지 않는다', () => {
    const body = { code: 'opaque_fixture', error: 'opaque_fixture', detail: 'opaque_fixture' };
    const error = interviewRequestError('live-token', new Response(null, { status: 400 }), body);
    expect(classifyInterviewIssue(error, 'connect')).toBe('interviewOther');
    expect(`${error} ${JSON.stringify(error)}`).not.toContain('opaque_fixture');
  });

  test('콘솔에는 진단에 필요한 상태와 표준 오류 이름만 남긴다', () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const denied = new DOMException('private_fixture', 'NotAllowedError');
      expect(reportInterviewIssue(denied, 'mic')).toBe('interviewMicDenied');
      reportInterviewIssue({ name: 'private_fixture', message: 'private_fixture' });
      reportInterviewIssue(interviewRequestError('live-token', new Response(null, { status: 429 }), {
        error: 'private_fixture', detail: 'private_fixture', code: 'rate_limited',
      }));
      const diagnostics = JSON.stringify(log.mock.calls);
      expect(diagnostics).toContain('NotAllowedError');
      expect(diagnostics).toContain('429');
      expect(diagnostics).toContain('rate_limited');
      expect(diagnostics).not.toContain('private_fixture');
    } finally {
      log.mockRestore();
    }
  });
});
