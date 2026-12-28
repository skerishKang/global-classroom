import React, { useCallback, useRef } from 'react';
import { ConversationItem, VoiceOption, AppSettings, TranslationMap } from '../types';
import { base64ToUint8Array } from '../utils/audioUtils';
import { mergeAudioBlobs } from '../utils/audioMixer';
import { resolveTtsVariant } from '../utils/ttsAudioVariant';
import { detectSourceLanguageHeuristic } from '../utils/interviewLanguageRouting';
import { SUPPORTED_LANGUAGES } from '../constants';
import { cancelSpeech, loadVoices, pickVoiceFor, speakOne, speechAvailable } from '../utils/browserSpeech';

interface UseAudioPlayerProps {
    history: ConversationItem[];
    setHistory: React.Dispatch<React.SetStateAction<ConversationItem[]>>;
    selectedVoice: VoiceOption;
    settings: AppSettings;
    postApi: <T>(endpoint: string, body: any) => Promise<T>;
    playPCM: (base64: string) => Promise<void>;
    stopPCM: () => void;
    MODEL_TTS: string;
    t: TranslationMap;
    notify: (message: string, type: 'error' | 'info') => void;
    /** The screen's output language code, used only when nothing else tells the language. */
    outputLanguageCode?: string;
}

export function useAudioPlayer({
    history,
    setHistory,
    selectedVoice,
    settings,
    postApi,
    playPCM,
    stopPCM,
    MODEL_TTS,
    notify,
    t,
    outputLanguageCode = '',
}: UseAudioPlayerProps) {
    void selectedVoice; void settings; void postApi; void playPCM; void stopPCM; void MODEL_TTS;

    const runSeq = useRef(0);
    const missingNotified = useRef<Set<string>>(new Set());

    const splitTextForTts = (text: string, maxLen: number): string[] => {
        const normalized = String(text || '').replace(/\s+/g, ' ').trim();
        if (!normalized || normalized.length <= maxLen) return normalized ? [normalized] : [];
        const separators = new Set(['.', '!', '?', '。', '！', '？', '\n']);
        const sentences: string[] = [];
        let current = '';
        for (let i = 0; i < normalized.length; i++) {
            const ch = normalized[i];
            current += ch;
            if (separators.has(ch)) {
                const s = current.trim();
                if (s) sentences.push(s);
                current = '';
            }
        }
        if (current.trim()) sentences.push(current.trim());
        const chunks: string[] = [];
        let buf = '';
        for (const s of sentences) {
            if (!buf) {
                if (s.length <= maxLen) buf = s;
                else {
                    for (let i = 0; i < s.length; i += maxLen) {
                        const part = s.slice(i, i + maxLen).trim();
                        if (part) chunks.push(part);
                    }
                }
                continue;
            }
            const next = `${buf} ${s}`;
            if (next.length <= maxLen) buf = next;
            else {
                chunks.push(buf);
                if (s.length <= maxLen) buf = s;
                else {
                    for (let i = 0; i < s.length; i += maxLen) {
                        const part = s.slice(i, i + maxLen).trim();
                        if (part) chunks.push(part);
                    }
                    buf = '';
                }
            }
        }
        if (buf) chunks.push(buf);
        return chunks;
    };

    const updateStatus = (id: string | undefined, status: 'playing' | 'error' | undefined) => {
        if (!id) return;
        setHistory(prev => prev.map(item => item.id === id ? { ...item, ttsStatus: status } : item));
    };

    const languageOf = (target: string, text: string): string =>
        (target || detectSourceLanguageHeuristic(text) || outputLanguageCode || '').trim();

    const languageName = (code: string): string =>
        SUPPORTED_LANGUAGES.find((language) => language.code === code)?.name || code;

    const playTTS = async (text: string, id?: string, notifyOnErrorValue: boolean = false): Promise<void> => {
        const requestedText = String(text || '').trim();
        if (!requestedText) return;

        // The line's own translation language wins; the screen output language is only a last resort.
        const item = id ? history.find(i => i.id === id) : undefined;
        const variant = resolveTtsVariant(item, requestedText);
        if (!variant.text) return;

        cancelSpeech();
        ++runSeq.current;
        const token = runSeq.current;

        if (!speechAvailable()) {
            updateStatus(id, 'error');
            notify(t.dialogs.readAloudFailed, 'error');
            setTimeout(() => updateStatus(id, undefined), 3000);
            return;
        }

        const langCode = languageOf(variant.target, variant.text);
        const voices = await loadVoices();
        if (token !== runSeq.current) return;

        const voice = pickVoiceFor(langCode, voices);
        if (!voice) {
            // Never read with another language's voice and never fall back to a server model.
            if (notifyOnErrorValue || !missingNotified.current.has(langCode)) {
                missingNotified.current.add(langCode);
                notify(t.dialogs.ttsNoVoice.replace('{language}', languageName(langCode)), 'error');
            }
            updateStatus(id, 'error');
            setTimeout(() => updateStatus(id, undefined), 3000);
            return;
        }

        updateStatus(id, 'playing');
        for (const chunk of splitTextForTts(variant.text, 200)) {
            if (token !== runSeq.current) { updateStatus(id, undefined); return; }
            const end = await speakOne(chunk, voice.lang, voice);
            if (end === 'canceled' || token !== runSeq.current) { updateStatus(id, undefined); return; }
            if (end === 'error') {
                updateStatus(id, 'error');
                if (notifyOnErrorValue) notify(t.dialogs.readAloudFailed, 'error');
                setTimeout(() => updateStatus(id, undefined), 3000);
                return;
            }
        }
        updateStatus(id, undefined);
    };

    const stopTTS = useCallback(() => {
        runSeq.current += 1;
        cancelSpeech();
        stopPCM();
        setHistory(prev => prev.map(item => item.ttsStatus === 'playing' ? { ...item, ttsStatus: undefined } : item));
    }, [setHistory, stopPCM]);

    const playAll = async () => {
        await stopTTS();
        ++runSeq.current;
        const token = runSeq.current;
        for (const item of history) {
            if (token !== runSeq.current) return;
            if (item.translated) {
                await playTTS(item.translated, item.id, false);
                if (token !== runSeq.current) return;
                await new Promise(r => setTimeout(r, 500));
            }
        }
    };

    const handleDownloadSessionAudio = async (sessionItems: ConversationItem[], sessionTitle: string) => {
        try {
            const audioItems = sessionItems.filter(item => item.audioBase64);
            if (audioItems.length === 0) {
                notify(t.screen.noPlayableAudio, 'info');
                return;
            }

            const blobs = audioItems.map(item => {
                const bytes = base64ToUint8Array(item.audioBase64!);
                return new Blob([bytes.buffer as any], { type: 'audio/wav' });
            });

            const mergedBlob = await mergeAudioBlobs(blobs);
            const url = URL.createObjectURL(mergedBlob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${sessionTitle || 'session'}_audio.wav`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        } catch (e) {
            console.error("Audio export failed", e);
            notify(t.dialogs.saveAudioFailed, 'error');
        }
    };

    return {
        playTTS,
        stopTTS,
        playAll,
        handleDownloadSessionAudio
    };
}
