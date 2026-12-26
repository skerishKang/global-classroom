import { describe, expect, test } from 'vitest';
import { TRANSLATIONS, UI_LANGUAGES } from '../../constants';
import { ConnectionStatus } from '../../types';
import { interviewState } from '../../utils/interviewStatus';

describe('인터뷰 상태', () => {
    test.each([
        [ConnectionStatus.DISCONNECTED, false, 'ready'],
        [ConnectionStatus.CONNECTING, false, 'connecting'],
        [ConnectionStatus.CONNECTED, true, 'listening'],
        [ConnectionStatus.CONNECTED, false, 'ready'],
        [ConnectionStatus.ERROR, false, 'error'],
        [ConnectionStatus.ERROR, true, 'error'],
    ] as const)('%s, mic=%s → %s', (status, mic, expected) => {
        expect(interviewState(status, mic)).toBe(expected);
    });
});

const labels = {
    ko: ['준비됨', '연결 중', '듣는 중', '오류', '대화 기록', '받아쓴 글', '로그인이 필요합니다'],
    en: ['Ready', 'Connecting', 'Listening', 'Error', 'Conversation history', 'Transcript', 'Sign in required'],
    ja: ['準備完了', '接続中', '聞き取り中', 'エラー', '会話履歴', '文字起こし', 'ログインが必要です'],
    zh: ['已就绪', '连接中', '正在聆听', '错误', '对话记录', '转写文本', '请先登录'],
    vi: ['Sẵn sàng', 'Đang kết nối', 'Đang nghe', 'Lỗi', 'Lịch sử trò chuyện', 'Bản chép lời', 'Bạn cần đăng nhập'],
    es: ['Listo', 'Conectando', 'Escuchando', 'Error', 'Historial de conversaciones', 'Transcripción', 'Debes iniciar sesión'],
    fr: ['Prêt', 'Connexion en cours', 'Écoute en cours', 'Erreur', 'Historique des conversations', 'Transcription', 'Connexion requise'],
    de: ['Bereit', 'Verbindungsaufbau', 'Hört zu', 'Fehler', 'Gesprächsverlauf', 'Mitschrift', 'Anmeldung erforderlich'],
    ru: ['Готово', 'Подключение', 'Слушаю', 'Ошибка', 'История разговоров', 'Расшифровка', 'Необходимо войти'],
};

test.each(UI_LANGUAGES)('$code: 상태·기록·카드·로그인 문구', ({ code }) => {
    const u = TRANSLATIONS[code].interviewUi;
    expect([u.ready, u.connecting, u.listening, u.error, u.history, u.transcript, u.loginRequired])
        .toEqual(labels[code as keyof typeof labels]);
    for (const text of Object.values(u)) {
        expect(text.trim()).not.toBe('');
        expect(text).not.toMatch(/gemini|groq|browser stt|whisper/i);
        if (code !== 'ko') expect(text).not.toMatch(/[가-힣]/);
    }
});
