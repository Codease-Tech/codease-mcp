import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { writeToken } from '../src/config.ts';
import { openConnection } from '../src/connection.ts';
import { fakeFetch, tempRoot, json } from './support.ts';

const XML = readFileSync(fileURLToPath(new URL('./fixtures/small-process.xml', import.meta.url)), 'utf8');

/** A fake that simulates server state: the real client, gates, Platform and Writer work together. */
function fakeServer() {
  const versions = [
    { id: 'v1', processId: 'p1', state: 0, number: '1.0.0', description: 'live', editAllowed: true, lastUpdateDate: 't1', lastUpdatedBy: { caption: 'Ayşe' } },
  ] as Array<Record<string, unknown>>;
  const original: Record<string, string> = { v1: XML };
  const copy: Record<string, string> = {};
  let lockId = 0;
  let clock = 1;
  const path = (c: { url: string }): string => new URL(c.url).pathname.replace(/^\/rpc\//, '');
  const { fetchImpl, calls } = fakeFetch([
    [/\/rpc\//, (c) => {
      const p = JSON.parse(c.body ?? '{}') as Record<string, string>;
      const s = versions.find((x) => x.id === (p.versionId ?? p.id));

      switch (path(c)) {
        case 'Folders/getFolderTree': return json({ d: { folders: [{ id: 'k1', name: 'MCP Test', folders: [] }, { id: 'k2', name: 'Live', folders: [] }] } });
        case 'Folders/listProcesses': return json({ d: p.folderId === 'k1' ? [{ id: 'p1', name: 'Masraf' }] : [] });
        case 'Processes/get': return json({ d: { id: 'p1', name: 'Masraf', folderId: 'k1', versions: versions } });
        case 'ProcessVersions/get': return json({ d: s });
        case 'ProcessVersions/createVersion': {
          versions.unshift({ id: 'v2', processId: 'p1', state: 1, number: '2.0.0', description: p.description, editAllowed: true, lastUpdateDate: `t${++clock}`, lastUpdatedBy: null });
          original.v2 = '<ProcessDefinition Version="4"><Pools /></ProcessDefinition>';

          return json({ d: { id: 'v2', number: '2.0.0' } });
        }
        case 'ProcessVersions/editGraph':
          if ((p as Record<string, unknown>).readOnly === true) return json({ d: { graph: original[p.versionId] } });
          if (s) s.state = 2;

          return json({ d: { graph: copy[p.versionId] ?? original[p.versionId], lockId: `L${++lockId}` } });
        case 'ProcessVersions/saveGraph': copy[p.versionId] = p.graph; return json({ d: null });
        case 'ProcessVersions/validateForPublish': return json({ d: [] });
        case 'ProcessVersions/commitGraph':
          original[p.versionId] = copy[p.versionId];
          delete copy[p.versionId];
          if (s) { s.state = 1; s.lastUpdateDate = `t${++clock}`; }

          return json({ d: true });
        case 'Locks/release': return json({ d: null });
        default: return json({ message: 'unexpected call' }, 500);
      }
    }],
  ]);

  return { fetchImpl, calls, original, versions, paths: () => calls.map(path) };
}

test('end to end: open version → edit → push → save; the active version is never written', async () => {
  tempRoot({ environments: { metropol: { address: 'https://ornek.codease.io/', writeFolders: ['MCP Test'] } } });
  writeToken('metropol', 'T');

  const server = fakeServer();
  const { writer, platform } = openConnection('metropol', server.fetchImpl);
  const realNow = Date.now;
  let advance = 0;

  Date.now = () => realNow() + advance;

  try {
    const opened = await writer.openVersion('p1', 'AI trial');

    assert.equal(opened.version.id, 'v2');
    assert.equal(opened.version.state, 'TestMode');
    assert.equal(readFileSync(opened.file, 'utf8'), XML);

    const newText = XML.replace('Taslak Kaydet', 'Move To Draft');

    writeFileSync(opened.file, newText);
    advance += 6000;

    const pushRecord = await writer.push('v2', opened.file);

    assert.deepEqual([pushRecord.diffs, pushRecord.validation], [[], []]);
    assert.equal(server.original.v2.includes('Move To Draft'), false);

    advance += 6000;
    assert.equal((await writer.save('v2')).version.state, 'TestMode');
    assert.equal(server.original.v2, newText);
    assert.equal(server.original.v1, XML);
    assert.equal(server.versions.find((s) => s.id === 'v1')?.state, 0);
    assert.equal(await platform.readXml('v2'), newText);

    advance += 6000;
    await assert.rejects(writer.push('v1', opened.file), /Active/);

    const writes = server.calls.filter((c) => /saveGraph|commitGraph|"readOnly":false/.test(c.url + (c.body ?? '')));

    assert.ok(writes.length > 0 && writes.every((c) => JSON.parse(c.body ?? '{}').versionId === 'v2'));
    assert.ok(!server.paths().some((y) => /changeState|delete|copyTo/i.test(y)));
    assert.ok(server.calls.every((c) => c.headers.authentication === 'Bearer T'));
  } finally {
    Date.now = realNow;
  }
});
