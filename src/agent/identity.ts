import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Environment } from '../config.ts';
import { loginWithPassword } from '../codease/auth.ts';
import { RpcClient } from '../codease/rpc.ts';
import { CodeaseError, userError } from '../errors.ts';

interface DomainInfo {
  admin?: boolean;
  anon?: boolean;
  user?: { id?: string; name?: string };
}

/** Asks CodEase about the token (`Domain/getInfo`). The token is not stored; invalid → 401, server unreachable → 502. */
export async function verifyUser(environment: Environment, token: string, fetchImpl?: typeof fetch): Promise<{ id: string; name: string; admin: boolean }> {
  let info: DomainInfo | undefined;

  try {
    info = await new RpcClient({ baseUrl: environment.address, token, fetchImpl }).call<DomainInfo>('Domain', 'getInfo');
  } catch (e) {
    if (e instanceof CodeaseError && e.httpStatus === 401) throw userError('auth.invalidSession', {}, 401);

    throw e;
  }

  if (!info || info.anon === true) throw userError('auth.invalidSession', {}, 401);

  const name = info.user?.name || 'User';

  // Session ownership is bound to the user id, not the display name (two users with the same name must not mix).
  return { id: info.user?.id || name, name, admin: info.admin === true };
}

/** CodEase email/password login + administrator check. Neither the password nor the obtained token is stored anywhere. */
export async function adminLogin(environment: Environment, email: string, password: string, fetchImpl?: typeof fetch): Promise<{ name: string }> {
  const { token } = await loginWithPassword(email, password, { baseUrl: environment.address, fetchImpl });
  const k = await verifyUser(environment, token, fetchImpl);

  if (!k.admin) throw userError('admin.notAdmin', {}, 403);

  return { name: k.name };
}

const EIGHT_HOURS = 8 * 3600_000;

/** Admin panel cookies: `base64url(json).base64url(HMAC-SHA256)`, with expiry; no server-side state. */
export class AdminSessions {
  private readonly timeout: number;
  private readonly now: () => number;

  constructor(private readonly key: Buffer, o: { ttlMs?: number; now?: () => number } = {}) {
    this.timeout = o.ttlMs ?? EIGHT_HOURS;
    this.now = o.now ?? Date.now;
  }

  /** `operator: true` marks the server operator (global settings); otherwise the session is a tenant administrator bound to `tenant`. */
  issue(k: { tenant: string; name: string; operator?: boolean }): string {
    const data = Buffer.from(JSON.stringify({ k: k.tenant, a: k.name, o: k.operator === true ? 1 : undefined, e: this.now() + this.timeout })).toString('base64url');

    return `${data}.${this.sign(data)}`;
  }

  validate(cookie: string | null): { tenant: string; name: string; operator: boolean } | null {
    if (!cookie) return null;

    const chunks = cookie.split('.');

    if (chunks.length !== 2) return null;

    const [data, signature] = chunks;
    const expected = Buffer.from(this.sign(data));
    const received = Buffer.from(signature);

    if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null;

    try {
      const o = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as { k?: unknown; a?: unknown; o?: unknown; e?: unknown };

      if (typeof o.k !== 'string' || typeof o.a !== 'string' || typeof o.e !== 'number' || o.e <= this.now()) return null;

      return { tenant: o.k, name: o.a, operator: o.o === 1 };
    } catch {
      return null;
    }
  }

  private sign(data: string): string {
    return createHmac('sha256', this.key).update(data).digest('base64url');
  }
}

/** Counts failed login attempts per key; after `limit` failures it blocks until the window has passed. */
export class LoginLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, { count: number; first: number }>();

  constructor(o: { limit?: number; windowMs?: number; now?: () => number } = {}) {
    this.limit = o.limit ?? 5;
    this.windowMs = o.windowMs ?? 15 * 60_000;
    this.now = o.now ?? Date.now;
  }

  isBlocked(key: string): boolean {
    return this.retryAfterSeconds(key) > 0;
  }

  recordFailure(key: string): void {
    const now = this.now();

    for (const [k, v] of this.entries) if (now - v.first >= this.windowMs) this.entries.delete(k);

    const record = this.entries.get(key);

    if (record) record.count++;
    else this.entries.set(key, { count: 1, first: now });
  }

  reset(key: string): void {
    this.entries.delete(key);
  }

  retryAfterSeconds(key: string): number {
    const record = this.entries.get(key);

    if (!record || record.count < this.limit) return 0;

    const remaining = record.first + this.windowMs - this.now();

    return remaining > 0 ? Math.ceil(remaining / 1000) : 0;
  }
}

/** Cookie signing key; if missing (or corrupt) 32 random bytes are generated and written with mode 0600. */
export function loadAdminKey(file: string): Buffer {
  if (existsSync(file)) {
    const current = readFileSync(file);

    if (current.length === 32) return current;
  }

  const key = randomBytes(32);

  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, key, { mode: 0o600 });

  return key;
}

/** Constant-time comparison of the operator key (the key's length is not secret-sensitive here, the content is). */
export function operatorKeyMatches(configured: string, given: string): boolean {
  const a = createHmac('sha256', 'operator').update(configured).digest();
  const b = createHmac('sha256', 'operator').update(given).digest();

  return timingSafeEqual(a, b);
}
