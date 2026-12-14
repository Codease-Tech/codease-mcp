import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInContext } from '../src/context.ts';
import { writeAuditLog } from '../src/audit-log.ts';

test('with a user in the context the audit record gets a user field; without a context the record is unchanged', () => {
  const root = mkdtempSync(join(tmpdir(), 'audit-user-'));

  runInContext({ root, environments: [], token: () => null, user: 'Ayşe Yılmaz' }, () => writeAuditLog({ operation: 'save', environment: 'a' }));
  runInContext({ root, environments: [], token: () => null }, () => writeAuditLog({ operation: 'save', environment: 'b' }));

  const lines = readFileSync(join(root, 'audit.jsonl'), 'utf8').trim().split('\n').map((s) => JSON.parse(s));
  assert.deepEqual(lines, [{ operation: 'save', environment: 'a', user: 'Ayşe Yılmaz' }, { operation: 'save', environment: 'b' }]);
});

test('an existing user field in the record is not overwritten by the context', () => {
  const root = mkdtempSync(join(tmpdir(), 'audit-user-'));
  runInContext({ root, environments: [], token: () => null, user: 'Context' }, () => writeAuditLog({ operation: 'x', user: 'Record' }));

  assert.equal(JSON.parse(readFileSync(join(root, 'audit.jsonl'), 'utf8')).user, 'Record');
});

test('with a tenant in the context every audit record names the tenant', () => {
  const root = mkdtempSync(join(tmpdir(), 'audit-user-'));
  runInContext({ root, environments: [], token: () => null, user: 'U', tenant: 'https://a.codease.io/' }, () => writeAuditLog({ operation: 'save', environment: 'a.codease.io' }));

  assert.deepEqual(JSON.parse(readFileSync(join(root, 'audit.jsonl'), 'utf8')), { tenant: 'https://a.codease.io/', user: 'U', operation: 'save', environment: 'a.codease.io' });
});
