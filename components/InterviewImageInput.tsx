import React, { useEffect, useRef, useState } from 'react';
import { TRANSLATIONS } from '../constants';
import { imageErrorMessage, imageFailureCode, prepareInterviewImage, type ImageFailure } from '../utils/interviewImage';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onImage: (blob: Blob) => Promise<void>;
  onCamera: () => void;
  uiLangCode: string;
}

/** Explicit user-action image capture; never records screens in the background. */
export default function InterviewImageInput({ isOpen, onClose, onImage, onCamera, uiLangCode }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ImageFailure | null>(null);
  const t = TRANSLATIONS[uiLangCode] || TRANSLATIONS.ko;

  const processImage = async (blob: Blob) => {
    let fallback: ImageFailure = 'read';
    try {
      const converted = await prepareInterviewImage(blob);
      fallback = 'import';
      await onImage(converted);
      onClose();
    } catch (error) {
      setFailure(imageFailureCode(error, fallback));
    }
  };

  const importBlob = async (blob: Blob) => {
    setBusy(true);
    setFailure(null);
    try {
      await processImage(blob);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    const paste = (event: ClipboardEvent) => {
      if (busy) return;
      const image = [...(event.clipboardData?.items || [])]
        .find((item) => item.kind === 'file' && item.type.startsWith('image/'));
      const file = image?.getAsFile();
      if (!file) return;
      event.preventDefault();
      void importBlob(file);
    };
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  }, [isOpen, onImage, busy]);

  if (!isOpen) return null;

  const captureScreen = async () => {
    const getDisplayMedia = navigator.mediaDevices?.getDisplayMedia?.bind(navigator.mediaDevices);
    if (!getDisplayMedia) {
      setFailure('screenUnsupported');
      return;
    }
    setBusy(true);
    setFailure(null);
    let stream: MediaStream | undefined;
    let video: HTMLVideoElement | undefined;
    try {
      stream = await getDisplayMedia({ video: true, audio: false });
      video = document.createElement('video');
      video.srcObject = stream;
      video.muted = true;
      await video.play();
      if (!video.videoWidth || !video.videoHeight) return setFailure('screenFrame');
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const context = canvas.getContext('2d');
      if (!context) return setFailure('screenCapture');
      context.drawImage(video, 0, 0);
      const frame = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
      if (!frame) return setFailure('screenCapture');
      await processImage(frame);
    } catch (error) {
      const denied = !stream && error instanceof Error && ['NotAllowedError', 'SecurityError', 'AbortError'].includes(error.name);
      setFailure(denied ? 'screenPermission' : 'screenCapture');
    } finally {
      video?.pause();
      if (video) video.srcObject = null;
      stream?.getTracks().forEach((track) => track.stop());
      setBusy(false);
    }
  };

  return (
    <div data-testid="interview-image-dialog" role="dialog" aria-modal="true"
      aria-label={t.screen.imgReadQuestion}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-gray-900">{t.screen.imgReadQuestion}</h2>
          <button type="button" aria-label={t.summaryClose} disabled={busy} onClick={onClose}
            className="rounded-full p-2 text-gray-500 hover:bg-gray-100">✕</button>
        </div>
        <p className="mt-2 text-sm text-gray-600">
          {t.screen.imgInterviewHint}
        </p>
        <input ref={fileRef} type="file" data-testid="interview-image-file" accept="image/jpeg,image/png,image/webp"
          className="hidden" onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void importBlob(file);
          }}/>
        <div className="mt-4 grid gap-2">
          <button type="button" disabled={busy} onClick={() => fileRef.current?.click()}
            className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-left font-semibold text-indigo-800 hover:bg-indigo-100">
            {t.screen.imgChooseFile}
          </button>
          <div data-testid="interview-image-paste-hint" className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-700">
            {t.screen.imgPasteHint}
          </div>
          <button type="button" data-testid="interview-screen-capture" disabled={busy} onClick={() => void captureScreen()}
            className="rounded-xl border border-gray-200 px-4 py-3 text-left font-semibold text-gray-800 hover:bg-gray-50">
            {t.screen.imgCaptureScreen}
          </button>
          <button type="button" disabled={busy} onClick={() => { onClose(); onCamera(); }}
            className="rounded-xl border border-gray-200 px-4 py-3 text-left font-semibold text-gray-800 hover:bg-gray-50">
            {t.screen.imgTakePhoto}
          </button>
        </div>
        {busy && <p role="status" className="mt-3 text-sm text-indigo-600">{t.screen.imgAnalyzing}</p>}
        {failure && <p role="alert" className="mt-3 text-sm text-red-600">{imageErrorMessage(t, failure)}</p>}
      </div>
    </div>
  );
}
