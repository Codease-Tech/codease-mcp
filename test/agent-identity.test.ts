import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AdminSessions, LoginLimiter, loadAdminKey, adminLogin, verifyUser } from '../src/agent/identity.ts';
import type { Environment } from '../src/config.ts';
import { AppError } from '../src/errors.ts';
import { fakeFetch, loginChain, json } from './support.ts';

const BASE = 'https://example.codease.io/';
const ENVIRONMENT: Environment = { name: 'example.codease.io', address: BASE, writeFolders: [] };
const info = (extra: Record<string, unknown> = {}) => ({ level: 1, admin: false, anon: false, user: { id: 'u1', name: 'Alice Smith', type: 'User' }, ...extra });
const getInfo = (body: () => Response) => [/rpc\/Domain\/getInfo$/, body] as [RegExp, () => Response];

test('verifyUser: getInfo admin:true → {name, admin:true}; the token goes in the Authentication header', async () => {
  const { fetchImpl, calls } = fakeFetch([getInfo(() => json({ d: info({ admin: true }) }))]);
  const k = await verifyUser(ENVIRONMENT, 'TOKEN-1', fetchImpl);

  assert.deepEqual(k, { id: 'u1', name: 'Alice Smith', admin: true });
  assert.equal(calls[0].headers.Authentication ?? calls[0].headers.authentication, 'Bearer TOKEN-1');
  assert.equal(calls[0].url, `${BASE}rpc/Domain/getInfo`);
});

test('verifyUser: a non-admin user gives {admin:false}', async () => {
  const { fetchImpl } = fakeFetch([getInfo(() => json({ d: info() }))]);
  assert.deepEqual(await verifyUser(ENVIRONMENT, 'T', fetchImpl), { id: 'u1', name: 'Alice Smith', admin: false });

  // without an id the display name is used as the identity
  const { fetchImpl: f2 } = fakeFetch([getInfo(() => json({ d: info({ user: { name: 'Bob' } }) }))]);
  assert.deepEqual(await verifyUser(ENVIRONMENT, 'T', f2), { id: 'Bob', name: 'Bob', admin: false });
});

test('verifyUser: anon:true and 401 → AppError 401 "The CodEase session is not valid."; the token is not in the message', async () => {
  for (const response of [() => json({ d: info({ anon: true }) }), () => json({ message: 'Unauthorized' }, 401)]) {
    const { fetchImpl } = fakeFetch([getInfo(response)]);

    await assert.rejects(verifyUser(ENVIRONMENT, 'SECRET-TOKEN', fetchImpl), (e: Error) => {
      assert.ok(e instanceof AppError);
      assert.equal((e as AppError).status, 401);
      assert.equal(e.message, 'The CodEase session is not valid.');
      assert.equal((e as AppError).key, 'auth.invalidSession');
      assert.ok(!e.message.includes('SECRET-TOKEN'));
      return true;
    });
  }
});

test('verifyUser: an unreachable server gives 502, not 401 (the session is not considered invalid)', async () => {
  const fetchImpl = (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;
  await assert.rejects(verifyUser(ENVIRONMENT, 'T', fetchImpl), (e: Error) => (e as AppError).status === 502);
});

test('adminLogin: logs in with the password and returns the name when admin:true', async () => {
  const { fetchImpl, calls } = combined(loginChain(BASE), () => json({ d: info({ admin: true }) }));
  const r = await adminLogin(ENVIRONMENT, 'user@example.com', 'p@ss wörd&1', fetchImpl);

  assert.deepEqual(r, { name: 'Alice Smith' });
  assert.ok(calls.some((c) => /rpc\/Domain\/getInfo$/.test(c)));
});

test('adminLogin: admin:false → 403 "This user is not a CodEase administrator."', async () => {
  const { fetchImpl } = combined(loginChain(BASE), () => json({ d: info({ admin: false }) }));

  await assert.rejects(adminLogin(ENVIRONMENT, 'user@example.com', 'p@ss wörd&1', fetchImpl), (e: Error) => (e as AppError).status === 403 && e.message === 'This user is not a CodEase administrator.' && (e as AppError).key === 'admin.notAdmin');
});

test('adminLogin: a wrong password gives AppError 401 and the password is not in the message', async () => {
  const { fetchImpl } = combined(loginChain(BASE, { fail: true }), () => json({ d: info({ admin: true }) }));

  await assert.rejects(adminLogin(ENVIRONMENT, 'user@example.com', 'p@ss wörd&1', fetchImpl), (e: Error) => {
    assert.equal((e as AppError).status, 401);
    assert.ok(!e.message.includes('wörd'));
    return true;
  });
});

/** Routes Domain/getInfo requests to the given response and everything else (the login chain) to the loginChain fake. */
function combined(chain: ReturnType<typeof loginChain>, getInfoResponse: () => Response): { fetchImpl: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push(String(url));

    return /rpc\/Domain\/getInfo$/.test(String(url)) ? getInfoResponse() : chain.fetchImpl(url, init);
  }) as unknown as typeof fetch;

  return { fetchImpl, calls };
}

const key = () => Buffer.alloc(32, 7);

test('cookie issue/validate round trip', () => {
  const o = new AdminSessions(key());
  const cookie = o.issue({ tenant: 'example.codease.io', name: 'Alice' });

  assert.match(cookie, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(o.validate(cookie), { tenant: 'example.codease.io', name: 'Alice', operator: false });
  assert.equal(o.validate(o.issue({ tenant: '', name: 'operator', operator: true }))?.operator, true);
});

test('a tampered, foreign-signed, malformed or expired cookie gives null', () => {
  let now = 1_000_000;
  const o = new AdminSessions(key(), { ttlMs: 1000, now: () => now });
  const cookie = o.issue({ tenant: 'a', name: 'x' });
  const [data, signature] = cookie.split('.');
  const someoneElse = Buffer.from(JSON.stringify({ k: 'b', a: 'y', e: now + 99999 })).toString('base64url');

  assert.equal(o.validate(`${someoneElse}.${signature}`), null, 'data changed');
  assert.equal(o.validate(`${data}.${signature.slice(0, -2)}AA`), null, 'signature changed');
  assert.equal(o.validate(`${data}.`), null);
  assert.equal(o.validate(data), null);
  assert.equal(o.validate('a.b.c'), null);
  assert.equal(o.validate(''), null);
  assert.equal(o.validate(null), null);
  assert.equal(new AdminSessions(Buffer.alloc(32, 9), { now: () => now }).validate(cookie), null, 'other key');

  now += 999;
  assert.notEqual(o.validate(cookie), null);
  now += 2;
  assert.equal(o.validate(cookie), null, 'expired');
});

test('the default cookie lifetime is 8 hours', () => {
  let now = 0;
  const o = new AdminSessions(key(), { now: () => now });
  const cookie = o.issue({ tenant: 'a', name: 'x' });

  now = 8 * 3600_000 - 1;
  assert.notEqual(o.validate(cookie), null);
  now = 8 * 3600_000 + 1;
  assert.equal(o.validate(cookie), null);
});

test('limiter: blocks after 5 failures, unblocks when the window passes, reset clears; keys are independent', () => {
  let now = 0;
  const s = new LoginLimiter({ now: () => now });

  for (let i = 0; i < 4; i++) s.recordFailure('ip1');
  assert.equal(s.isBlocked('ip1'), false);
  s.recordFailure('ip1');
  assert.equal(s.isBlocked('ip1'), true);
  assert.equal(s.isBlocked('ip2'), false);
  assert.equal(s.retryAfterSeconds('ip1'), 900);

  now = 600_000;
  assert.equal(s.retryAfterSeconds('ip1'), 300);
  now = 15 * 60_000 + 1;
  assert.equal(s.isBlocked('ip1'), false);
  assert.equal(s.retryAfterSeconds('ip1'), 0);

  for (let i = 0; i < 5; i++) s.recordFailure('ip3');
  assert.equal(s.isBlocked('ip3'), true);
  s.reset('ip3');
  assert.equal(s.isBlocked('ip3'), false);
});

test('limiter: the first failure after the window has passed restarts the counter', () => {
  let now = 0;
  const s = new LoginLimiter({ limit: 2, windowMs: 1000, now: () => now });
  s.recordFailure('k');
  now = 2000;
  s.recordFailure('k');
  assert.equal(s.isBlocked('k'), false, 'a failure from the old window does not count');
  s.recordFailure('k');
  assert.equal(s.isBlocked('k'), true);
});

test('loadAdminKey: when missing, generates 32 bytes and writes them 0600; a second call returns the same key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-identity-'));
  const file = join(dir, 'sub', 'admin.key');
  assert.ok(!existsSync(file));

  const a = loadAdminKey(file);
  assert.equal(a.length, 32);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(loadAdminKey(file), a);
  assert.deepEqual(readFileSync(file), a);
});

test('loadAdminKey: a corrupt/short file is replaced with a new key (old cookies become invalid)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-identity-'));
  const file = join(dir, 'admin.key');
  writeFileSync(file, 'short', { mode: 0o600 });

  const fresh = loadAdminKey(file);
  assert.equal(fresh.length, 32);
  assert.deepEqual(readFileSync(file), fresh);
});
