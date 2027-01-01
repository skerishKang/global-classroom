import { isUtf8 } from 'node:buffer';

export type Signal =
  | { type: 'offer' | 'answer'; sdp: string }
  | { type: 'ice'; candidate: string; sdpMid: string | null; sdpMLineIndex: number | null };

export type Command =
  | { type: 'pong' }
  | { type: 'raise' | 'lower' | 'leave' | 'end' }
  | { type: 'create'; delivery?: 2 }
  | { type: 'join'; roomId: string; delivery?: 2 }
  | { type: 'resume'; roomId: string; ticket: string; after: number; delivery?: 2 }
  | { type: 'text'; text: string; lang: string; serial?: number; grant?: string }
  | { type: 'restrict' | 'video'; value: boolean }
  | { type: 'approve' | 'deny'; id: string }
  | { type: 'signal'; to: string; data: Signal };

export type ErrorCode = 'invalid' | 'forbidden' | 'not_found' | 'full' | 'limited'
  | 'already_hosting' | 'invalid_ticket' | 'unavailable';

export function isCode(value: unknown): value is string {
  return typeof value === 'string' && /^\d{6}$/.test(value);
}

export function isHandle(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value);
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function exact(row: Record<string, unknown>, ...fields: string[]) {
  return Object.keys(row).length === fields.length + 1 && Object.hasOwn(row, 'type')
    && fields.every(field => Object.hasOwn(row, field));
}

function admission(row: Record<string, unknown>, ...fields: string[]) {
  return exact(row, ...fields) || (row.delivery === 2 && exact(row, ...fields, 'delivery'));
}

function clean(value: unknown): value is string {
  // JSON escapes can still introduce unpaired surrogate code units in a valid UTF-8 frame.
  return typeof value === 'string' && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ud800-\udfff]/u.test(value);
}

function signal(data: unknown): data is Signal {
  if (!object(data)) return false;
  if (data.type === 'offer' || data.type === 'answer') {
    return exact(data, 'sdp') && clean(data.sdp) && data.sdp.trim().length > 0
      && Buffer.byteLength(data.sdp) <= 48 * 1024;
  }
  const { candidate, sdpMid, sdpMLineIndex: index } = data;
  return data.type === 'ice' && exact(data, 'candidate', 'sdpMid', 'sdpMLineIndex')
    && clean(candidate) && Buffer.byteLength(candidate) <= 4096
    && (sdpMid === null || (clean(sdpMid) && Buffer.byteLength(sdpMid) <= 256))
    && (index === null || (typeof index === 'number' && Number.isInteger(index) && index >= 0 && index <= 65535));
}

function valid(cmd: unknown): cmd is Command {
  if (!object(cmd)) return false;
  switch (cmd.type) {
    case 'create':
      return admission(cmd);
    case 'pong':
      return exact(cmd);
    case 'raise': case 'lower': case 'leave': case 'end':
      return exact(cmd);
    case 'join':
      return admission(cmd, 'roomId') && isCode(cmd.roomId);
    case 'resume':
      return admission(cmd, 'roomId', 'ticket', 'after') && isCode(cmd.roomId)
        && typeof cmd.ticket === 'string' && cmd.ticket.length > 0 && cmd.ticket.length <= 1024
        && typeof cmd.after === 'number' && Number.isSafeInteger(cmd.after) && cmd.after >= 0;
    case 'text':
      return (exact(cmd, 'text', 'lang') || (exact(cmd, 'text', 'lang', 'grant', 'serial')
        && isHandle(cmd.grant) && typeof cmd.serial === 'number' && Number.isSafeInteger(cmd.serial) && cmd.serial > 0))
        && clean(cmd.text) && cmd.text.length <= 4000
        && cmd.text.trim().length > 0 && [...cmd.text].length <= 2000
        && typeof cmd.lang === 'string' && cmd.lang.length <= 35 && /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(cmd.lang);
    case 'video': case 'restrict':
      return exact(cmd, 'value') && typeof cmd.value === 'boolean';
    case 'approve': case 'deny':
      return exact(cmd, 'id') && isHandle(cmd.id);
    case 'signal':
      return exact(cmd, 'to', 'data') && isHandle(cmd.to) && signal(cmd.data);
    default: return false;
  }
}

export function parseCommand(raw: unknown, binary: boolean): Command | undefined {
  if (binary || !(typeof raw === 'string' || Buffer.isBuffer(raw))) return;
  if (Buffer.byteLength(raw) > 65_536 || (Buffer.isBuffer(raw) && !isUtf8(raw))) return;
  try {
    const cmd: unknown = JSON.parse(raw.toString());
    if (valid(cmd)) return cmd;
  } catch { /* Reject malformed JSON without logging the input. */ }
}
