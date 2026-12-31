import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isHandle } from './liveRoomProtocol';

export const LIFETIME = 12 * 60 * 60_000;
export const handle = () => randomBytes(16).toString('base64url');

export interface Pass {
  roomId: string;
  instance: string;
  epoch: string;
  id: string;
  host: boolean;
  first: number;
  visit?: string;
  expires: number;
}

export function createTickets(secret: string | Buffer) {
  if (!secret.length) throw new Error('Live rooms require a signing key');

  // Scope sender IDs to a single room instance. A fresh join by the same
  // account must still suppress its own rows during replay.
  function memberId(instance: string, subject?: string) {
    if (!subject) return handle();
    return createHmac('sha256', secret).update('live/member/v1:').update(instance)
      .update(JSON.stringify(subject)).digest().subarray(0, 16).toString('base64url');
  }

  function signature(body: string, subject?: string) {
    // The authenticated subject is additional MAC input, never part of the pass.
    return createHmac('sha256', secret).update('live/pass/v1:').update(body)
      .update(JSON.stringify(subject ?? null)).digest('base64url');
  }

  function issue({ roomId, instance, epoch, id, host, first, expires, visit }: Pass, subject?: string) {
    const body = Buffer.from(JSON.stringify({ roomId, instance, epoch, id, host, first, expires, visit })).toString('base64url');
    return `${body}.${signature(body, subject)}`;
  }

  function verify(ticket: string, subject: string | undefined, roomId: string, at: number): Pass | undefined {
    const parts = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(ticket);
    if (!parts) return;
    const [, body, tag] = parts;
    if (!timingSafeEqual(Buffer.from(tag), Buffer.from(signature(body, subject)))) return;
    try {
      const pass: Pass = JSON.parse(Buffer.from(body, 'base64url').toString());
      if (pass.roomId !== roomId || !isHandle(pass.instance) || !isHandle(pass.epoch) || !isHandle(pass.id)
        || (pass.visit !== undefined && !isHandle(pass.visit))
        || typeof pass.host !== 'boolean' || (pass.host && !subject)
        || !Number.isSafeInteger(pass.first) || pass.first < 0
        || !Number.isSafeInteger(pass.expires) || pass.expires <= at) return;
      return pass;
    } catch { return; }
  }

  return { memberId, issue, verify };
}
