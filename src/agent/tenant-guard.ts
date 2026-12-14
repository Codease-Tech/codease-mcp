import { lookup } from 'node:dns/promises';
import { userError } from '../errors.ts';
import { isBlockedIp, isIpLiteral, type TenantAddress } from '../tenant-access.ts';

/** Resolves a host name to all its IP addresses (injectable for tests). */
export type HostResolver = (host: string) => Promise<string[]>;

export const systemResolver: HostResolver = async (host) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/**
 * Always-on guard run before any outbound request to a tenant. Allowed: https to a host name whose
 * every resolved IP is public. The only exception is a tenant explicitly listed as the exact host `localhost` / `127.0.0.1`
 * (http or https), meant for local development. IP-literal hosts are refused. Refused → 403; DNS failure → 502.
 *
 * Note: the check resolves the name once; the later HTTP request resolves it again (no DNS pinning without extra
 * dependencies), so a hostile DNS server with a very short TTL could still answer differently in between.
 */
export async function assertSafeTenant(target: TenantAddress, explicitLocal: boolean, resolve: HostResolver): Promise<void> {
  if (explicitLocal && LOCAL_HOSTS.has(target.host)) return;
  if (target.scheme !== 'https:' || isIpLiteral(target.host) || LOCAL_HOSTS.has(target.host)) throw userError('chat.tenantUnsafe', {}, 403);

  let addresses: string[];

  try {
    addresses = await resolve(target.host);
  } catch {
    throw userError('chat.tenantUnresolvable', {}, 502);
  }

  if (addresses.length === 0) throw userError('chat.tenantUnresolvable', {}, 502);
  if (addresses.some(isBlockedIp)) throw userError('chat.tenantUnsafe', {}, 403);
}
