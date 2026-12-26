import type { TranslationMap, VisionNotification } from '../types';

type PreparationFailure = 'format' | 'size' | 'conversion' | 'convertedSize';

// Keep the existing diagnostic messages for non-UI callers.
class ImagePreparationError extends Error {
  constructor(readonly reason: PreparationFailure, message: string) {
    super(message);
  }
}

export type ImageFailure = PreparationFailure | 'screenUnsupported' | 'screenPermission' | 'screenFrame'
  | 'screenCapture' | 'read' | 'analysis' | 'import' | 'sessionChanged' | 'noContent' | 'trial' | `HTTP ${string}`;

// Store only a reason or postApi's status number, never provider or browser text.
export function imageFailureCode(error: unknown, fallback: ImageFailure): ImageFailure {
  if ((error as { code?: unknown } | null)?.code === 'trial_exhausted') return 'trial';
  if (error instanceof ImagePreparationError) return error.reason;
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const status = /^API Error ([45]\d{2})\b/.exec(message)?.[1];
  return status ? `HTTP ${status}` : fallback;
}

export function imageErrorMessage(t: TranslationMap, reason: string | undefined): string {
  switch (reason) {
    case 'trial': return t.dialogs.interviewTrialLimit;
    case 'format': return t.screen.imgUnsupportedFormat;
    case 'size': return t.screen.imgSizeLimit;
    case 'conversion': return t.screen.imgConversionFailed;
    case 'convertedSize': return t.screen.imgConvertedSizeLimit;
    case 'screenUnsupported': return t.screen.imgScreenUnsupported;
    case 'screenPermission': return t.screen.imgScreenPermission;
    case 'screenFrame': return t.screen.imgFrameFailed;
    case 'screenCapture': return t.screen.imgScreenFailed;
    case 'read': return t.screen.imgReadFailed;
    case 'import': return t.screen.imgImportFailed;
    case 'sessionChanged': return t.screen.imgSessionChanged;
    case 'noContent': return t.screen.imgNoContent;
  }
  const status = /^HTTP ([45]\d{2})$/.exec(reason || '')?.[1];
  if (!status) return t.screen.imgAnalysisFailed;
  const message = status === '413' ? t.screen.imgRequestTooLarge
    : status === '429' ? t.screen.imgRateLimited
    : status === '401' || status === '403' ? t.screen.imgAccessDenied
    : t.screen.imgAnalysisFailed;
  return `${message} (HTTP ${status})`;
}

export function visionStatusMessage(t: TranslationMap, notification: VisionNotification): string {
  switch (notification.status) {
    case 'capturing': return t.screen.imgCapturing;
    case 'analyzing': return t.visionAnalyzing;
    case 'translating': return t.screen.imgTranslating;
    case 'error': return imageErrorMessage(t, notification.error);
    default: return t.screen.imgWaiting;
  }
}

/** All image sources must become a bounded JPEG before the existing vision API. */
export async function prepareInterviewImage(blob: Blob): Promise<Blob> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(blob.type)) {
    throw new ImagePreparationError('format', 'JPG, PNG, WEBP 이미지만 지원합니다.');
  }
  if (!blob.size || blob.size > 15 * 1024 * 1024) {
    throw new ImagePreparationError('size', '이미지는 15MB 이하만 선택할 수 있습니다.');
  }
  const bitmap = await createImageBitmap(blob);
  try {
    let maxSide = 1600;
    for (const quality of [0.82, 0.66, 0.5]) {
      const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new ImagePreparationError('conversion', '이미지 변환이 불가능합니다.');
      context.fillStyle = 'white';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (jpeg && jpeg.size > 0 && jpeg.size <= 3 * 1024 * 1024) return jpeg;
      maxSide = 1280;
    }
    throw new ImagePreparationError('convertedSize', '이미지 변환 크기가 제한을 초과했습니다.');
  } finally {
    bitmap.close();
  }
}
