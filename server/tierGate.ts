// Member tier gate: the one place the rule order lives.
//
// Switched on only when GC_TIER_GATE is exactly "1". When it is off every
// request behaves as it did before.
import { TIER_ROUTES } from '../functions/_lib/routes.js';
import type { Endpoint } from './handlers';
import type { MemberTier } from './memberTier';

export interface SignedClient {
  clientIp: string;
  clientHost: string;
  subject?: string;
  role?: string;
}

export interface TierRefusal {
  status: number;
  code: string;
  error: string;
  headers?: Record<string, string>;
}

export interface TierGate {
  enabled: boolean;
  applies(path: string): boolean;
  /** null = allowed, otherwise the refusal to send. */
  refuse(client: SignedClient, hasUserKey: boolean): Promise<TierRefusal | null>;
  membership(client: SignedClient): Promise<Record<string, unknown>>;
}

const GATED = new Set<string>(TIER_ROUTES);
const PERSONA_ROLE = /^persona:(pk_[0-9a-f]{16})$/;
const PERSONA_ACCOUNT_PREFIX = 'sub_persona_';

const loginRequired: TierRefusal = { status: 401, code: 'login_required', error: '로그인이 필요합니다.' };
const ownKeyRequired: TierRefusal = { status: 403, code: 'own_key_required', error: '개인 키를 등록해 주세요.' };
const checkFailed: TierRefusal = {
  status: 503,
  code: 'member_check_failed',
  error: '회원 등급을 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.',
  headers: { 'retry-after': '5' },
};

export function createTierGate(options: {
  enabled: boolean;
  tierOf: (account: string, clientHost: string) => Promise<MemberTier | null>;
  personaActive: (keyId: string, subject: string) => boolean;
}): TierGate {
  const { enabled } = options;
  const applies = (path: string) => enabled && GATED.has(path);

  const personaOf = (role: string | undefined): string | null => {
    if (!role || !role.startsWith('persona:')) return null;
    const match = PERSONA_ROLE.exec(role);
    return match ? match[1] : null;
  };

  async function decide(client: SignedClient, hasUserKey: boolean): Promise<TierRefusal | null> {
    // 1. Not signed in.
    if (!client.subject) return loginRequired;
    // 2. Persona: the key must still be alive in this server's table.
    const personaKid = personaOf(client.role);
    if (personaKid) {
      return options.personaActive(personaKid, client.subject) ? null : loginRequired;
    }
    // 3. Own key (personal or class): pass without asking for a tier.
    if (hasUserKey) return null;
    // 4. Administrator.
    if (client.role === 'admin') return null;
    // A persona account without its role cannot be checked against the table.
    if (client.subject.startsWith(PERSONA_ACCOUNT_PREFIX)) return checkFailed;
    // 5. Tier. 6. Unknown counts as "cannot confirm".
    const tier = await options.tierOf(client.subject, client.clientHost);
    if (tier === null) return checkFailed;
    if (tier === 'free') return ownKeyRequired;
    return null;
  }

  return {
    enabled,
    applies,
    refuse: decide,
    async membership(client) {
      if (!enabled) return { gate: false };
      const signedOut = { gate: true, signedIn: false, access: 'unknown', tier: null };

      // A persona is only signed in while its key is alive; a revoked key is the
      // same as no session at all.
      const personaKid = personaOf(client.role);
      if (personaKid) {
        if (!client.subject || !options.personaActive(personaKid, client.subject)) return signedOut;
        return { gate: true, signedIn: true, access: 'shared', tier: 'max' };
      }
      if (!client.subject) return signedOut;
      // A persona account without its role cannot be confirmed; the tier is not asked.
      if (client.subject.startsWith(PERSONA_ACCOUNT_PREFIX)) return signedOut;
      if (client.role === 'admin') return { gate: true, signedIn: true, access: 'shared', tier: 'admin' };

      const tier = await options.tierOf(client.subject, client.clientHost);
      if (tier === null) return { gate: true, signedIn: true, access: 'unknown', tier: null };
      // access follows the tier only; a personal key never changes this answer.
      return { gate: true, signedIn: true, access: tier === 'free' ? 'own_key' : 'shared', tier };
    },
  };
}

/** POST /api/membership (never gated itself). */
export function createMembershipEndpoint(gate: TierGate): Endpoint {
  return {
    async run(request) {
      const payload = await gate.membership({
        clientIp: request.headers['x-nf-client-connection-ip'] ?? '',
        clientHost: request.clientHost,
        ...(request.subject ? { subject: request.subject } : {}),
        ...(request.role ? { role: request.role } : {}),
      });
      return {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        body: JSON.stringify(payload),
      };
    },
  };
}
