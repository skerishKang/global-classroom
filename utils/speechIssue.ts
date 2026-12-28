import type { TranslationMap } from '../types';
import { classifyInterviewIssue, interviewRequestError, type InterviewIssue } from './interviewIssue';

// This marker is part of existing saved rows and translation variants. Localize
// only the displayed text, never the value used for edits, sharing or playback.
export const TRANSLATION_ERROR = '번역 오류';

export function displayTranslation(text: string, t: TranslationMap): string {
    return text === TRANSLATION_ERROR ? t.screen.speechTranslationError : text;
}

export type UsageLimit = 'trial' | 'rate' | 'key' | 'login' | 'ownkey' | 'tiercheck';

export function apiUsageLimit(error: unknown): UsageLimit | undefined {
    const code = (error as { code?: unknown } | null)?.code;
    // Voice requests may carry the trial classification only in their issue,
    // e.g. a 429 with zero remaining and an unreadable body.
    const issue = classifyInterviewIssue(error);
    if (code === 'user_key_rejected' || issue === 'interviewKeyRejected') return 'key';
    if (code === 'login_required' || issue === 'interviewLoginRequired') return 'login';
    if (code === 'own_key_required' || issue === 'interviewOwnKeyRequired') return 'ownkey';
    if (code === 'member_check_failed' || issue === 'interviewMemberCheckFailed') return 'tiercheck';
    if (code === 'trial_exhausted' || issue === 'interviewTrialLimit') return 'trial';
    if (code === 'rate_limited' || issue === 'interviewLimit') return 'rate';
}

/** Discard untrusted response text, including statusText, at the HTTP boundary. */
export function apiRequestError(
    endpoint: string,
    response: Pick<Response, 'status' | 'headers'>,
    body: unknown,
): Error {
    if (endpoint === 'live-token' || endpoint === 'transcribe') {
        return interviewRequestError(endpoint, response, body);
    }
    const { status, headers } = response;
    const data = body as { code?: unknown; detail?: unknown } | null;
    let code: 'trial_exhausted' | 'rate_limited' | 'user_key_rejected' | 'login_required' | 'own_key_required' | 'member_check_failed' | undefined;
    // The last successful trial request can also have zero remaining.
    if (data?.code === 'user_key_rejected') {
        // The server already decided this is the caller's own refused key.
        code = 'user_key_rejected';
    } else if (data?.code === 'login_required' || data?.code === 'own_key_required' || data?.code === 'member_check_failed') {
        // The member tier gate refused this request.
        code = data.code as 'login_required' | 'own_key_required' | 'member_check_failed';
    } else if (data?.code === 'trial_exhausted' || (status === 429 && headers?.get('x-trial-remaining') === '0')) {
        code = 'trial_exhausted';
    } else if (status === 429 || data?.code === 'rate_limited' || data?.code === 'RESOURCE_EXHAUSTED'
        || (endpoint === 'translate' && (data?.detail === 'rate_limited' || data?.detail === 'RESOURCE_EXHAUSTED'))) {
        // /translate can report the last provider outcome on an HTTP 500.
        code = 'rate_limited';
    }
    // Keep the status prefix understood by parseSummaryApiError, without the
    // response body. Screens can use apiUsageLimit rather than parsing text.
    return Object.assign(new Error(`API Error ${status}`), { status, code });
}

export type SpeechReason = InterviewIssue
    | 'speechShareEnded'
    | 'speechInputFailed'
    | 'speechReadFailed'
    | 'speechNoSpeech'
    | 'speechRecognitionAborted'
    | 'speechSendFailed'
    | 'speechTokenFailed'
    | 'speechNoTranscript'
    | 'speechLiveClosed'
    | 'speechLiveError'
    | 'speechMicStartFailed'
    | 'speechBrowserActive'
    | 'speechRecordedActive';

export type SpeechMessage = '' | SpeechReason | {
    reason: SpeechReason;
    action: 'speechSwitching' | 'speechSystemStopped';
};

function isDialogReason(reason: SpeechReason): reason is InterviewIssue {
    return reason.startsWith('interview');
}

/** Resolve at render time so an open notice follows the current UI language. */
export function speechIssueText(message: SpeechMessage, t: TranslationMap): string {
    if (!message) return '';
    const reason = typeof message === 'string' ? message : message.reason;
    // General mode names the two actual audio checkboxes in the share picker
    // and explains how to continue after a free trial.
    const text = reason === 'interviewShareNoAudio' ? t.screen.speechShareNoAudio
        : reason === 'interviewTrialLimit' ? t.screen.speechTrialLimit
        : isDialogReason(reason) ? t.dialogs[reason] : t.screen[reason];
    return typeof message === 'string' ? text : `${text} ${t.screen[message.action]}`;
}
