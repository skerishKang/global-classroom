import type { AudioInputMode } from '../types';

// Only these dialog keys cross the boundary into the interview screen.
export type InterviewIssue =
  | 'interviewMicDenied'
  | 'interviewNoInput'
  | 'interviewShareCanceled'
  | 'interviewShareUnsupported'
  | 'interviewShareNoAudio'
  | 'interviewShareUnavailable'
  | 'interviewLimit'
  | 'interviewTrialLimit'
  | 'interviewKeyMissing'
  | 'interviewKeyRejected'
  | 'interviewGroqKeyNeeded'
  | 'interviewLoginRequired'
  | 'interviewOwnKeyRequired'
  | 'interviewMemberCheckFailed'
  | 'interviewConnection'
  | 'interviewOther';

type Source = AudioInputMode | 'connect' | 'other';

class InterviewRequestError extends Error {
  constructor(readonly issue: InterviewIssue, readonly status: number, readonly code?: string) {
    super(issue);
  }
}

const requestCodes = new Set([
  'rate_limited', 'trial_exhausted', 'api_not_configured', 'upstream_timeout',
  'upstream_unreachable', 'upstream_invalid_response', 'internal_error', 'proxy_proof_required',
  'user_key_rejected', 'login_required', 'own_key_required', 'member_check_failed',
]);
const inputErrorNames = new Set([
  'NotAllowedError', 'NotFoundError', 'NotReadableError', 'SecurityError', 'AbortError',
  'NetworkError', 'TimeoutError', 'SystemAudioCanceledError', 'SystemAudioUnsupportedError',
  'SystemAudioUnavailableError',
]);

/** Capture the HTTP evidence before the caller discards the response. */
export function interviewRequestError(
  endpoint: 'live-token' | 'transcribe',
  { status, headers }: Pick<Response, 'status' | 'headers'>,
  body: unknown,
): Error {
  const data = body as { code?: unknown; error?: unknown } | null;
  const code = data?.code;
  let issue: InterviewIssue = 'interviewOther';
  // The last successful trial request can also carry zero remaining.
  if (code === 'user_key_rejected') {
    // The server already decided this is the caller's own refused key.
    issue = 'interviewKeyRejected';
  } else if (code === 'login_required') {
    issue = 'interviewLoginRequired';
  } else if (code === 'own_key_required') {
    issue = 'interviewOwnKeyRequired';
  } else if (code === 'member_check_failed') {
    issue = 'interviewMemberCheckFailed';
  } else if (code === 'trial_exhausted' || (status === 429 && headers?.get('x-trial-remaining') === '0')) {
    issue = 'interviewTrialLimit';
  } else if (status === 429 || code === 'rate_limited') {
    issue = 'interviewLimit';
  } else if (
    // These two handlers return an untagged error for a missing key. The
    // proxy's 503 (api_not_configured) and the server's 500 carry a code.
    status === (endpoint === 'live-token' ? 503 : 500)
    && code == null && typeof data?.error === 'string' && !headers?.get('retry-after')
  ) {
    issue = 'interviewKeyMissing';
  } else if ([408, 502, 503, 504].includes(status) || code === 'upstream_timeout' || code === 'upstream_unreachable') {
    issue = 'interviewConnection';
  }
  const safeCode = typeof code === 'string' && requestCodes.has(code) ? code : undefined;
  return new InterviewRequestError(issue, status, safeCode);
}

export function classifyInterviewIssue(error: unknown, source: Source = 'other'): InterviewIssue {
  if (error instanceof InterviewRequestError) return error.issue;
  const failure = error as { name?: unknown; status?: unknown; code?: unknown; error?: unknown } | null;
  const name = failure?.name;
  if (failure?.code === 'user_key_rejected') return 'interviewKeyRejected';
  if (failure?.code === 'login_required') return 'interviewLoginRequired';
  if (failure?.code === 'own_key_required') return 'interviewOwnKeyRequired';
  if (failure?.code === 'member_check_failed') return 'interviewMemberCheckFailed';
  if (failure?.status === 429 || failure?.code === 429) return 'interviewLimit';
  if (name === 'NetworkError' || name === 'TimeoutError' || failure?.error === 'network') return 'interviewConnection';
  if (source === 'connect') return 'interviewConnection';
  if (source === 'other') return 'interviewOther';

  // In both mode inputSource wraps a canceled display picker before opening
  // the microphone. A subsequent bare NotAllowedError belongs to the mic.
  if (name === 'SystemAudioCanceledError') return 'interviewShareCanceled';
  if (name === 'SystemAudioUnsupportedError') return 'interviewShareUnsupported';
  if (name === 'SystemAudioUnavailableError') return 'interviewShareNoAudio';
  if (source === 'system') {
    if (name === 'NotAllowedError' || name === 'AbortError') return 'interviewShareCanceled';
    return 'interviewShareUnavailable';
  }
  if (name === 'NotAllowedError' || name === 'SecurityError' || failure?.error === 'not-allowed') return 'interviewMicDenied';
  if (name === 'NotFoundError' || failure?.error === 'audio-capture') return 'interviewNoInput';
  return 'interviewOther';
}

/** Keep diagnostics out of state. Never log a request, token, socket URL or free-form detail. */
export function reportInterviewIssue(error: unknown, source: Source = 'other'): InterviewIssue {
  const issue = classifyInterviewIssue(error, source);
  if (error instanceof InterviewRequestError) {
    console.warn('Interview audio', issue, error.status, error.code);
  } else {
    const name = (error as { name?: unknown } | null)?.name;
    console.warn('Interview audio', issue, typeof name === 'string' && inputErrorNames.has(name) ? name : source);
  }
  return issue;
}
