import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RpcClient } from '../src/codease/rpc.ts';
import { cultureFromCookieHeader, cultureOf, languageOf } from '../src/codease/culture.ts';
import { CodeaseError } from '../src/hatalar.ts';
import { fakeFetch, json } from './destek.ts';

const BASE = 'https://demo.example/';

test('RPC çağrısı: kök altında /rpc/<Servis>/<camelCase metot>, Authentication: Bearer başlığı, {d} açılır', async () => {
  const { fetchImpl, calls } = fakeFetch([[/rpc\/Folders\/getFolderTree$/, () => json({ d: { folders: [] } })]]);
  const rpc = new RpcClient({ baseUrl: BASE, token: 'TOK', fetchImpl });

  assert.deepEqual(await rpc.call('Folders', 'getFolderTree'), { folders: [] });
  assert.equal(calls[0].url, `${BASE}rpc/Folders/getFolderTree`);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers.authentication, 'Bearer TOK');
  assert.equal(calls[0].headers.authorization, undefined);
  assert.equal(calls[0].body, '{}');
});

test('parametreler adlarıyla gider; 500 hatası message/error alanlarıyla CodeaseError olur', async () => {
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

test('onUnauthorized verilmezse 401 tek çağrıda CodeaseError olur', async () => {
  const { fetchImpl, calls } = fakeFetch([[/rpc\/Folders\/getFolderTree$/, () => json({ Message: 'err' }, 401)]]);
  const rpc = new RpcClient({ baseUrl: BASE, token: 'OLD', fetchImpl });

  await assert.rejects(rpc.call('Folders', 'getFolderTree'), (e: CodeaseError) => e.httpStatus === 401);
  assert.equal(calls.length, 1);
});

test('kültür: bilinen cultPref çerez olarak gider; geçersizse gönderilmez', async () => {
  const { fetchImpl, calls } = fakeFetch([[/rpc\/Domain\/ping/, () => json({ d: 'pong' })]]);

  await new RpcClient({ baseUrl: BASE, token: 'TOK', culture: 'tr-TR', fetchImpl }).call('Domain', 'ping');
  await new RpcClient({ baseUrl: BASE, token: 'TOK', fetchImpl }).call('Domain', 'ping');
  await new RpcClient({ baseUrl: BASE, token: 'TOK', culture: 'tr-TR; .ASPXAUTH=x', fetchImpl }).call('Domain', 'ping');

  assert.equal(calls[0].headers.cookie, 'cultPref=tr-TR');
  assert.equal(calls[1].headers.cookie, undefined);
  assert.equal(calls[2].headers.cookie, undefined);
});

test('kültür: çerez metninden ve geçerlilik denetimi', () => {
  assert.equal(cultureFromCookieHeader('.ASPXAUTH=abc; cultPref=en-US'), 'en-US');
  assert.equal(cultureFromCookieHeader('.ASPXAUTH=abc'), null);
  assert.equal(cultureOf('tr'), 'tr');
  assert.equal(cultureOf('tr-TR\r\nx: y'), null);
  assert.equal(languageOf('tr-TR'), 'tr');
});

// --- inceleme bulguları ---

test('sunucu süresinde yanıt vermezse istek kesilir ve anlaşılır hata döner', async () => {
  const asili = ((_url: string, init?: RequestInit) =>
    new Promise<Response>((_coz, reddet) => {
      init?.signal?.addEventListener('abort', () => reddet(init.signal?.reason ?? new Error('aborted')));
    })) as unknown as typeof fetch;
  const rpc = new RpcClient({ baseUrl: BASE, token: 'TOK', fetchImpl: asili, timeoutMs: 20 });

  await assert.rejects(rpc.call('Folders', 'getFolderTree'), (e: CodeaseError) => e instanceof CodeaseError && /yanıt vermedi/.test(e.message));
});

test('JSON olmayan 200 yanıtı (ör. giriş sayfası) anlaşılır hataya çevrilir', async () => {
  const { fetchImpl } = fakeFetch([[/rpc\//, () => new Response('<html>login</html>', { status: 200 })]]);
  const rpc = new RpcClient({ baseUrl: BASE, token: 'TOK', fetchImpl });

  await assert.rejects(rpc.call('Folders', 'getFolderTree'), (e: CodeaseError) => e instanceof CodeaseError && /beklenen biçimde değil/.test(e.message));
});
