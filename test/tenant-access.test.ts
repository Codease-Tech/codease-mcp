import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bestTenantEntry, isBlockedIp, matchesPattern, normalizeOriginPattern, normalizeTenantPattern, originMatches, parseTenantAddress, parseTenantPattern,
} from '../src/tenant-access.ts';

/** Shared spec table (identical in the assistant project): tenant pattern input → stored form, or null when invalid. */
const TENANT_PATTERNS: Array<[string, string | null]> = [
  ['acme.codease.io', 'https://acme.codease.io/'],
  ['ACME.CodEase.IO', 'https://acme.codease.io/'],
  ['  acme.codease.io  ', 'https://acme.codease.io/'],
  ['https://acme.codease.io', 'https://acme.codease.io/'],
  ['https://acme.codease.io/', 'https://acme.codease.io/'],
  ['acme.codease.io:8443', 'https://acme.codease.io:8443/'],
  ['https://acme.codease.io:443/', 'https://acme.codease.io/'],
  ['*.codease.io', 'https://*.codease.io/'],
  ['https://*.codease.io/', 'https://*.codease.io/'],
  ['*.CODEASE.io:8443', 'https://*.codease.io:8443/'],
  ['*.co.uk', 'https://*.co.uk/'],
  ['http://localhost:3000', 'http://localhost:3000/'],
  ['http://127.0.0.1:8080/', 'http://127.0.0.1:8080/'],
  ['localhost', 'https://localhost/'],
  ['*', null],
  ['*.com', null],
  ['https://*', null],
  ['*.*.codease.io', null],
  ['a*.codease.io', null],
  ['acme.*.io', null],
  ['http://acme.codease.io', null],
  ['http://*.codease.io', null],
  ['ftp://acme.codease.io', null],
  ['https://acme.codease.io/app/', null],
  ['https://acme.codease.io/?x=1', null],
  ['https://user@acme.codease.io/', null],
  ['acme.codease.io:0', null],
  ['acme.codease.io:70000', null],
  ['acme.codease.io:', null],
  ['10.0.0.5', null],
  ['https://192.168.1.1/', null],
  ['169.254.169.254', null],
  ['[::1]', null],
  ['0x7f000001', null],
  ['1.2.3', null],
  ['*.0.0.1', null],
  ['', null],
  ['not a host', null],
  ['-bad.codease.io', null],
  ['acme..codease.io', null],
  ['acme_x.codease.io', null],
];

test('tenant patterns: normalisation and rejection table', () => {
  for (const [input, expected] of TENANT_PATTERNS) assert.equal(normalizeTenantPattern(input), expected, JSON.stringify(input));
  assert.equal(normalizeTenantPattern(42), null);
  assert.equal(normalizeTenantPattern(null), null);
});

/** pattern, concrete site root, matches? */
const MATCHES: Array<[string, string, boolean]> = [
  ['*.codease.io', 'https://a.codease.io/', true],
  ['*.codease.io', 'https://A.CodEase.io', true],
  ['*.codease.io', 'https://a.b.codease.io/', false],
  ['*.codease.io', 'https://codease.io/', false],
  ['*.codease.io', 'https://evilcodease.io/', false],
  ['*.codease.io', 'https://x.codease.io.evil.com/', false],
  ['*.codease.io', 'http://a.codease.io/', false],
  ['*.codease.io', 'https://a.codease.io:8443/', false],
  ['*.codease.io:8443', 'https://a.codease.io:8443/', true],
  ['*.codease.io:8443', 'https://a.codease.io/', false],
  ['acme.codease.io', 'https://acme.codease.io/', true],
  ['acme.codease.io', 'https://acme.codease.io:443/', true],
  ['acme.codease.io', 'https://x.acme.codease.io/', false],
  ['acme.codease.io', 'https://acme.codease.io:8443/', false],
  ['http://localhost:3000', 'http://localhost:3000/', true],
  ['http://localhost:3000', 'https://localhost:3000/', false],
  ['http://localhost:3000', 'http://localhost:3001/', false],
];

test('tenant patterns: *. matches exactly one extra label; scheme and port must match; case-insensitive', () => {
  for (const [pattern, address, expected] of MATCHES) {
    const p = parseTenantPattern(pattern)!;
    const target = parseTenantAddress(address)!;

    assert.ok(p && target, `${pattern} / ${address}`);
    assert.equal(matchesPattern(p, target), expected, `${pattern} vs ${address}`);
  }
});

test('concrete tenant addresses: only a plain http(s) site root', () => {
  assert.equal(parseTenantAddress('https://A.codease.io')?.address, 'https://a.codease.io/');
  for (const bad of ['https://*.codease.io/', 'https://a.codease.io/app/', 'https://a.codease.io/?q', 'ftp://a.codease.io/', 'junk', '', 7]) {
    assert.equal(parseTenantAddress(bad), null, String(bad));
  }
});

test('specificity: an exact host beats a wildcard; the longer wildcard domain wins; invalid entries are skipped', () => {
  const entries = [
    { address: 'https://*.codease.io/', writeFolders: ['W'] },
    { address: 'https://acme.codease.io/', writeFolders: ['E'] },
    { address: 'https://*.eu.codease.io/', writeFolders: ['EU'] },
    { address: 'garbage', writeFolders: ['X'] },
  ];
  const pick = (a: string) => bestTenantEntry(entries, parseTenantAddress(a)!);

  assert.deepEqual(pick('https://acme.codease.io/'), { entry: entries[1], exact: true });
  assert.deepEqual(pick('https://other.codease.io/'), { entry: entries[0], exact: false });
  assert.deepEqual(pick('https://x.eu.codease.io/'), { entry: entries[2], exact: false });
  assert.equal(pick('https://a.b.codease.io/'), null);
  assert.equal(pick('https://codease.io/'), null);
  // order does not matter
  assert.deepEqual(bestTenantEntry([...entries].reverse(), parseTenantAddress('https://acme.codease.io/')!)?.entry, entries[1]);
});

const ORIGINS: Array<[string, string | null]> = [
  ['https://portal.example.com', 'https://portal.example.com'],
  ['https://portal.example.com/', 'https://portal.example.com'],
  ['HTTPS://Portal.Example.com:443', 'https://portal.example.com'],
  ['https://*.codease.io', 'https://*.codease.io'],
  ['http://localhost:5173', 'http://localhost:5173'],
  ['http://127.0.0.1', 'http://127.0.0.1'],
  ['http://portal.example.com', null],
  ['portal.example.com', null],
  ['https://*', null],
  ['https://*.com', null],
  ['https://portal.example.com/path', null],
  ['https://10.0.0.1', null],
  ['*', null],
  ['', null],
];

test('origin patterns: normalisation and rejection table', () => {
  for (const [input, expected] of ORIGINS) assert.equal(normalizeOriginPattern(input), expected, input);
});

test('origin matching: exact and one-label wildcard; null/junk origins never match', () => {
  const patterns = ['https://portal.example.com', 'https://*.codease.io', 'http://localhost:5173'];

  assert.ok(originMatches(patterns, 'https://portal.example.com'));
  assert.ok(originMatches(patterns, 'https://a.codease.io'));
  assert.ok(originMatches(patterns, 'http://localhost:5173'));
  for (const no of ['https://a.b.codease.io', 'https://codease.io', 'https://evilcodease.io', 'https://a.codease.io.evil.com', 'http://a.codease.io', 'http://localhost:5174', 'null', 'https://portal.example.com/x', 'junk']) {
    assert.equal(originMatches(patterns, no), false, no);
  }
});

test('blocked IPs: loopback, private, link-local, CGNAT, metadata, IPv6 local and embedded IPv4; public ones pass', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '169.254.169.254', '100.64.0.1', '100.127.255.255', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::a9fe:a9fe', '2002:a00:1::1', 'not-an-ip']) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
  for (const ip of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '::ffff:8.8.8.8']) assert.equal(isBlockedIp(ip), false, ip);
});
