import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rootDir, findEnvironment, readEnvironments, readToken } from '../src/config.ts';
import { getContext, runInContext, type Context } from '../src/context.ts';

const environment = (name: string) => ({ name, address: `https://${name}.codease.io/`, writeFolders: ['MCP Test'] });
const makeContext = (name: string, token: string | null): Context => ({ root: `/tmp/session-${name}`, environments: [environment(name)], token: (o) => (o === name ? token : null), user: `user-${name}` });

test('without a context: rootDir returns CODEASE_MCP_HOME and getContext is undefined', () => {
  const previous = process.env.CODEASE_MCP_HOME;
  process.env.CODEASE_MCP_HOME = '/tmp/previous-behaviour';
  try {
    assert.equal(rootDir(), '/tmp/previous-behaviour');
    assert.equal(getContext(), undefined);
  } finally {
    if (previous === undefined) delete process.env.CODEASE_MCP_HOME;
    else process.env.CODEASE_MCP_HOME = previous;
  }
});

test('inside a context rootDir, readEnvironments, findEnvironment and readToken read from the context', () => {
  runInContext(makeContext('a', 'TOKEN-A'), () => {
    assert.equal(rootDir(), '/tmp/session-a');
    assert.deepEqual(readEnvironments().map((o) => o.name), ['a']);
    assert.equal(findEnvironment('A').address, 'https://a.codease.io/');
    assert.equal(readToken('a'), 'TOKEN-A');
    assert.equal(readToken('other'), null);
    assert.equal(getContext()?.user, 'user-a');
  });
});

test('leaving the context restores the previous behaviour', () => {
  const previous = process.env.CODEASE_MCP_HOME;
  process.env.CODEASE_MCP_HOME = '/tmp/outside';
  try {
    runInContext(makeContext('a', 'T'), () => assert.equal(rootDir(), '/tmp/session-a'));
    assert.equal(rootDir(), '/tmp/outside');
  } finally {
    if (previous === undefined) delete process.env.CODEASE_MCP_HOME;
    else process.env.CODEASE_MCP_HOME = previous;
  }
});

test('two concurrent contexts do not mix (also after await)', async () => {
  const attempt = (name: string, token: string) =>
    runInContext(makeContext(name, token), async () => {
      await new Promise((r) => setTimeout(r, name === 'a' ? 15 : 3));
      return [rootDir(), readToken(name), readEnvironments().map((o) => o.name).join(), getContext()?.user];
    });

  const [a, b] = await Promise.all([attempt('a', 'TA'), attempt('b', 'TB')]);
  assert.deepEqual(a, ['/tmp/session-a', 'TA', 'a', 'user-a']);
  assert.deepEqual(b, ['/tmp/session-b', 'TB', 'b', 'user-b']);
});
