import { isIP } from 'node:net';

/**
 * Tenant and origin pattern rules (pure; no I/O). Shared spec with the assistant project: keep the semantics identical.
 *
 * Tenant pattern: a bare host (`acme.codease.io`, optional `:port`, case-insensitive, no path) or `*.<domain>`, optionally
 * written with `https://` and a trailing `/`. `*.<domain>` matches exactly ONE extra label (`a.codease.io` yes,
 * `a.b.codease.io` / `codease.io` / `evilcodease.io` no) and needs a domain of at least two labels (`*` and `*.com` are invalid).
 * IP literals are invalid, except `127.0.0.1`. `http://` is accepted only for the exact hosts `localhost` and `127.0.0.1`.
 * Stored form: `https://host[:port]/` (`https://*.domain[:port]/` for a wildcard; `http://localhost[:port]/` for local).
 *
 * Origin pattern: `https://host[:port]`, `https://*.domain[:port]` (same one-label rule) or `http://localhost[:port]` /
 * `http://127.0.0.1[:port]`. Stored form: no trailing slash. Default ports (443 / 80) are dropped everywhere.
 */

export interface HostPattern {
  scheme: 'https:' | 'http:';
  /** True for `*.<domain>`; `host` is then the domain after `*.`. */
  wildcard: boolean;
  /** Lower-case host name (or the wildcard's domain). */
  host: string;
  /** Explicit non-default port, or ''. */
  port: string;
}

export interface TenantAddress {
  scheme: 'https:' | 'http:';
  host: string;
  port: string;
  /** Normalised site root: `scheme://host[:port]/`. */
  address: string;
}

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/** True when `host` is written as an IP address (IPv4, IPv6 with or without brackets). */
export function isIpLiteral(host: string): boolean {
  const h = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;

  return isIP(h) !== 0;
}

/** A DNS host name: letters/digits/hyphens per label, at most 253 characters, not an IP, and unchanged by URL parsing. */
function validHostName(host: string): boolean {
  if (!host || host.length > 253 || isIpLiteral(host)) return false;
  if (!host.split('.').every((label) => LABEL.test(label))) return false;

  // Reject forms the URL parser rewrites (e.g. IPv4 shorthands such as "0x7f000001" or "1.2.3").
  try {
    return new URL(`https://${host}/`).hostname === host;
  } catch {
    return false;
  }
}

/** Splits `host[:port]`; returns null for a bad port. A default port for the scheme becomes ''. */
function splitPort(hostPort: string, scheme: 'https:' | 'http:'): { host: string; port: string } | null {
  const m = /^(.*?)(?::(\d{1,5}))?$/.exec(hostPort);

  if (!m) return null;

  const host = m[1];
  let port = m[2] ?? '';

  if (hostPort.endsWith(':')) return null;
  if (port) {
    const n = Number(port);

    if (n < 1 || n > 65535) return null;

    port = String(n);

    if ((scheme === 'https:' && port === '443') || (scheme === 'http:' && port === '80')) port = '';
  }

  return { host, port };
}

/** Parses `[scheme://]host[:port][/]` with the shared host rules; `requireScheme` for origins. */
function parseHostPattern(raw: unknown, o: { requireScheme: boolean; allowTrailingSlash: boolean }): HostPattern | null {
  if (typeof raw !== 'string') return null;

  let rest = raw.trim().toLowerCase();
  let scheme: 'https:' | 'http:' = 'https:';
  let explicitScheme = false;

  if (rest.startsWith('https://')) {
    rest = rest.slice(8);
    explicitScheme = true;
  } else if (rest.startsWith('http://')) {
    rest = rest.slice(7);
    scheme = 'http:';
    explicitScheme = true;
  }

  if (o.requireScheme && !explicitScheme) return null;
  if (o.allowTrailingSlash && rest.endsWith('/')) rest = rest.slice(0, -1);
  if (!rest || /[\s/\\?#@[\]%]/.test(rest)) return null;

  const split = splitPort(rest, scheme);

  if (!split) return null;

  const { host, port } = split;

  if (host.startsWith('*.')) {
    const domain = host.slice(2);

    if (scheme !== 'https:' || domain.split('.').length < 2 || !validHostName(domain)) return null;

    return { scheme, wildcard: true, host: domain, port };
  }

  if (host.includes('*')) return null;
  if (host === '127.0.0.1') return { scheme, wildcard: false, host, port };
  if (!validHostName(host)) return null;
  if (scheme === 'http:' && !LOCAL_HOSTS.has(host)) return null;

  return { scheme, wildcard: false, host, port };
}

/** A tenant pattern (see the module comment), or null when invalid. */
export function parseTenantPattern(raw: unknown): HostPattern | null {
  return parseHostPattern(raw, { requireScheme: false, allowTrailingSlash: true });
}

/** An allowed-origin pattern (see the module comment), or null when invalid. */
export function parseOriginPattern(raw: unknown): HostPattern | null {
  return parseHostPattern(raw, { requireScheme: true, allowTrailingSlash: true });
}

const hostPart = (p: { host: string; port: string }, wildcard = false): string => `${wildcard ? '*.' : ''}${p.host}${p.port ? `:${p.port}` : ''}`;

/** Stored tenant form: `https://host/`, `https://*.domain/`, `http://localhost:3000/`. */
export function formatTenantPattern(p: HostPattern): string {
  return `${p.scheme}//${hostPart(p, p.wildcard)}/`;
}

/** Stored origin form: `https://host`, `https://*.domain`, `http://localhost:3000`. */
export function formatOriginPattern(p: HostPattern): string {
  return `${p.scheme}//${hostPart(p, p.wildcard)}`;
}

/** Normalised tenant pattern string, or null when invalid. */
export function normalizeTenantPattern(raw: unknown): string | null {
  const p = parseTenantPattern(raw);

  return p ? formatTenantPattern(p) : null;
}

/** Normalised origin pattern string, or null when invalid. */
export function normalizeOriginPattern(raw: unknown): string | null {
  const p = parseOriginPattern(raw);

  return p ? formatOriginPattern(p) : null;
}

/** A concrete site root sent by a client (X-Codease-Root, admin login root): `http(s)://host[:port][/]`, nothing else. */
export function parseTenantAddress(raw: unknown): TenantAddress | null {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('*')) return null;

  let url: URL;

  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) return null;
  if (!url.hostname) return null;

  return { scheme: url.protocol, host: url.hostname, port: url.port, address: `${url.origin}/` };
}

/** Whether a concrete scheme/host/port matches a pattern (exact, or `*.` plus exactly one label). */
export function matchesPattern(p: HostPattern, target: { scheme: string; host: string; port: string }): boolean {
  if (p.scheme !== target.scheme || p.port !== target.port) return false;

  const host = target.host.toLowerCase();

  if (!p.wildcard) return host === p.host;
  if (!host.endsWith(`.${p.host}`)) return false;

  const label = host.slice(0, -(p.host.length + 1));

  return LABEL.test(label);
}

/**
 * The most specific entry whose address pattern matches `target`: an exact host beats a wildcard; among wildcards the
 * longer domain wins. Entries with an invalid address are skipped.
 */
export function bestTenantEntry<T extends { address: string }>(entries: readonly T[], target: TenantAddress): { entry: T; exact: boolean } | null {
  let best: { entry: T; exact: boolean; length: number } | null = null;

  for (const entry of entries) {
    const p = parseTenantPattern(entry.address);

    if (!p || !matchesPattern(p, target)) continue;

    const candidate = { entry, exact: !p.wildcard, length: p.wildcard ? p.host.length : Number.MAX_SAFE_INTEGER };

    if (!best || candidate.length > best.length) best = candidate;
  }

  return best ? { entry: best.entry, exact: best.exact } : null;
}

/** Whether a request Origin header matches one of the origin patterns. */
export function originMatches(patterns: readonly string[], origin: string): boolean {
  const target = parseConcreteOrigin(origin);

  return target !== null && patterns.some((raw) => {
    const p = parseOriginPattern(raw);

    return p !== null && matchesPattern(p, target);
  });
}

/** A browser Origin header value as scheme/host/port, or null (e.g. "null", paths, junk). */
export function parseConcreteOrigin(origin: string): { scheme: string; host: string; port: string } | null {
  try {
    const url = new URL(origin);

    if (url.origin !== origin.trim().toLowerCase()) return null;
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

    return { scheme: url.protocol, host: url.hostname, port: url.port };
  } catch {
    return null;
  }
}

function ipv4Blocked(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);

  return (
    a === 0 || // "this" network
    a === 10 || // private
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local, incl. 169.254.169.254 (cloud metadata)
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 168) || // private
    (a === 192 && b === 0 && ip.split('.')[2] === '0') || // IETF protocol assignments
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224 // multicast, reserved, broadcast
  );
}

/** Expands an IPv6 address to 8 numeric groups (handles "::" and an embedded IPv4 tail). */
function ipv6Groups(ip: string): number[] | null {
  let text = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);

  if (v4) {
    const [a, b, c, d] = v4[1].split('.').map(Number);

    text = text.slice(0, -v4[1].length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }

  const [head, tail] = text.includes('::') ? text.split('::') : [text, null];
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const fill = tail === null ? 0 : 8 - left.length - right.length;

  if (fill < 0) return null;

  const groups = [...left, ...Array<string>(fill).fill('0'), ...right].map((g) => parseInt(g || '0', 16));

  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

/**
 * True for addresses a tenant must never resolve to: loopback, private, link-local, CGNAT, cloud metadata, unspecified,
 * multicast/reserved; IPv6 loopback/unspecified, unique-local (fc00::/7), link-local and site-local, multicast, and IPv4
 * embedded in IPv6 (mapped, NAT64, 6to4) when that IPv4 is blocked. Anything that is not a valid IP is treated as blocked.
 */
export function isBlockedIp(ip: string): boolean {
  const family = isIP(ip.replace(/^\[|\]$/g, '').split('%')[0]);

  if (family === 4) return ipv4Blocked(ip);
  if (family !== 6) return true;

  const g = ipv6Groups(ip);

  if (!g) return true;

  const embedded = (hi: number, lo: number): string => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;

  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  if ((g[0] & 0xfe00) === 0xfc00) return true; // unique local
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true; // link-local, site-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return ipv4Blocked(embedded(g[6], g[7])); // mapped / compatible
  if (g[0] === 0x64 && g[1] === 0xff9b) return ipv4Blocked(embedded(g[6], g[7])); // NAT64
  if (g[0] === 0x2002) return ipv4Blocked(embedded(g[1], g[2])); // 6to4

  return false;
}
