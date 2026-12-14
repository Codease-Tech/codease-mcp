import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RpcClient } from '../src/codease/rpc.ts';
import { cultureFromCookieHeader, cultureOf, languageOf } from '../src/codease/culture.ts';
import { CodeaseError } from '../src/errors.ts';
import { fakeFetch, json } from './support.ts';

const BASE = 'https://demo.example/';

test('RPC call: /rpc/<Service>/<camelCase method> under the root, Authentication: Bearer header, {d} unwrapped', async () => {
  const { fetchImpl, calls } = fakeFetch([[/rpc\/Folders\/getFolderTree$/, () => json({ d: { folders: [] } })]]);
  const rpc = new RpcClient({ baseUrl: BASE, token: 'TOK', fetchImpl });

  assert.deepEqual(await rpc.call('Folders', 'getFolderTree'), { folders: [] });
  assert.equal(calls[0].url, `${BASE}rpc/Folders/getFolderTree`);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers.authentication, 'Bearer TOK');
  assert.equal(calls[0].headers.authorization, undefined);
  assert.equal(calls[0].body, '{}');
});

test('parameters are sent by name; a 500 error becomes a CodeaseError with the message/error fields', async () => {
  const { fetchImpl, calls } = fakeFetch([
    [/rpc\/ProcessVersions\/editGraph$/, () => json({ message: 'Item is locked', error: 'ItemLocked' }, 500)],
  ]);
  const rpc = new RpcClient({ baseUrl: BASE, token: 'TOK', fetchImpl });

  await assert.rejects(
    rpc.call('ProcessVersions', 'editGraph', { versionId: 'v1', format: true, readOnly: true }),
    (e: CodeaseError) => e instanceof CodeaseError && e.code === 'ItemLocked' && e.httpStatus === 500,
  );

  assert.deepEqual(JSON.parse(calls[0].body ?? ''), { versionId: 'v1', format: true, readOnly: true });
});

test('without onUnauthorized a 401 becomes a CodeaseError in a single call', async () => {
  const { fetchImpl, calls } = fakeFetch([[/rpc\/Folders\/getFolderTree$/, () => json({ Message: 'err' }, 401)]]);
  const rpc = new RpcClient({ baseUrl: BASE, token: 'OLD', fetchImpl });

  await assert.rejects(rpc.call('Folders', 'getFolderTree'), (e: CodeaseError) => e.httpStatus === 401);
  assert.equal(calls.length, 1);
});

test('culture: a known cultPref is sent as a cookie; an invalid one is not sent', async () => {
  const { fetchImpl, calls } = fakeFetch([[/rpc\/Domain\/ping/, () => json({ d: 'pong' })]]);

  await new RpcClient({ baseUrl: BASE, token: 'TOK', culture: 'tr-TR', fetchImpl }).call('Domain', 'ping');
  await new RpcClient({ baseUrl: BASE, token: 'TOK', fetchImpl }).call('Domain', 'ping');
  await new RpcClient({ baseUrl: BASE, token: 'TOK', culture: 'tr-TR; .ASPXAUTH=x', fetchImpl }).call('Domain', 'ping');

  assert.equal(calls[0].headers.cookie, 'cultPref=tr-TR');
  assert.equal(calls[1].headers.cookie, undefined);
  assert.equal(calls[2].headers.cookie, undefined);
});

test('culture: from a cookie string, and validity check', () => {
  assert.equal(cultureFromCookieHeader('.ASPXAUTH=abc; cultPref=en-US'), 'en-US');
  assert.equal(cultureFromCookieHeader('.ASPXAUTH=abc'), null);
  assert.equal(cultureOf('tr'), 'tr');
  assert.equal(cultureOf('tr-TR\r\nx: y'), null);
  assert.equal(languageOf('tr-TR'), 'tr');
});

// --- review findings ---

test('if the server does not answer in time the request is aborted with a clear error', async () => {
  const pending = ((_url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('aborted')));
    })) as unknown as typeof fetch;
  const rpc = new RpcClient({ baseUrl: BASE, token: 'TOK', fetchImpl: pending, timeoutMs: 20 });

  await assert.rejects(rpc.call('Folders', 'getFolderTree'), (e: CodeaseError) => e instanceof CodeaseError && /did not answer/.test(e.message));
});

test('a non-JSON 200 response (e.g. a login page) becomes a clear error', async () => {
  const { fetchImpl } = fakeFetch([[/rpc\//, () => new Response('<html>login</html>', { status: 200 })]]);
  const rpc = new RpcClient({ baseUrl: BASE, token: 'TOK', fetchImpl });

  await assert.rejects(rpc.call('Folders', 'getFolderTree'), (e: CodeaseError) => e instanceof CodeaseError && /not in the expected format/.test(e.message));
});
