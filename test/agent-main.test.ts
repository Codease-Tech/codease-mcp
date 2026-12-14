import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startupConfig } from '../src/agent/main.ts';
import { AppError } from '../src/errors.ts';

test('startup: defaults (port 8787, data directory rootDir, no tenants)', () => {
  const previous = process.env.CODEASE_MCP_HOME;
  process.env.CODEASE_MCP_HOME = '/tmp/agent-default';
  try {
    assert.deepEqual(startupConfig({}), { port: 8787, dataDir: '/tmp/agent-default', seedTenants: [], operatorKey: null });
  } finally {
    if (previous === undefined) delete process.env.CODEASE_MCP_HOME;
    else process.env.CODEASE_MCP_HOME = previous;
  }
});

test('startup: PORT, CODEASE_MCP_DATA and the tenant list (spaces/empty items cleaned)', () => {
  const a = startupConfig({ PORT: '9000', CODEASE_MCP_DATA: '/srv/data', CODEASE_MCP_TENANTS: ' https://a.codease.io , ,https://b.codease.io,' });
  assert.deepEqual(a, { port: 9000, dataDir: '/srv/data', seedTenants: ['https://a.codease.io', 'https://b.codease.io'], operatorKey: null });
});

test('startup: an invalid PORT gives an AppError', () => {
  for (const p of ['abc', '0', '70000', '80.5', '-1', '']) {
    if (p === '') { assert.equal(startupConfig({ PORT: '' }).port, 8787, 'empty PORT means the default'); continue; }

    assert.throws(() => startupConfig({ PORT: p }), (e: Error) => e instanceof AppError && /PORT/.test(e.message), p);
  }
});

test('startup: CODEASE_MCP_OPERATOR_KEY is trimmed; shorter than 16 characters is an AppError', () => {
  assert.equal(startupConfig({ CODEASE_MCP_OPERATOR_KEY: '  0123456789abcdef  ' }).operatorKey, '0123456789abcdef');
  assert.equal(startupConfig({ CODEASE_MCP_OPERATOR_KEY: '   ' }).operatorKey, null);
  assert.throws(() => startupConfig({ CODEASE_MCP_OPERATOR_KEY: 'short' }), (e: Error) => e instanceof AppError && /OPERATOR_KEY/.test(e.message));
});
