import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALWAYS_ASK_TOOLS, approvalCard, autoApproves, parseApprovalMode } from '../src/agent/approval-card.ts';

test('modes: unknown values ask; auto approves everything except version state changes; full approves all', () => {
  assert.equal(parseApprovalMode('auto'), 'auto');
  assert.equal(parseApprovalMode('full'), 'full');
  assert.equal(parseApprovalMode('yes'), 'ask');
  assert.equal(parseApprovalMode(undefined), 'ask');

  for (const tool of ['start_work_item', 'work_item_action', 'push_process', 'save_process', 'create_process']) {
    assert.equal(autoApproves('ask', tool), false);
    assert.equal(autoApproves('auto', tool), true);
    assert.equal(autoApproves('full', tool), true);
  }

  for (const tool of ALWAYS_ASK_TOOLS) {
    assert.equal(autoApproves('auto', tool), false, `${tool} still asks in auto`);
    assert.equal(autoApproves('full', tool), true);
  }

  assert.deepEqual([...ALWAYS_ASK_TOOLS].sort(), ['activate_version', 'archive_version', 'set_version_test']);
});

test('cards: readable title and lines for work items, nothing dropped from the raw JSON, long values shortened in lines only', () => {
  const start = approvalCard('start_work_item', { environment: 'e', process: 'p1', step: 'Ayarlar' }, 'tr', 1500);

  assert.equal(start.title, 'p1 sürecinin “Ayarlar” adımı başlatılacak');
  assert.match(start.raw, /"step": "Ayarlar"/);

  const long = 'x'.repeat(500);
  const act = approvalCard('work_item_action', { workItem: 'w1', action: 'Save', fields: { 'A/B': 'v' }, rows: [{ path: 'Companies/Company', values: [{ field: 'Id', value: '1' }, { field: 'Name', value: long }] }] }, 'en', 5000);

  assert.equal(act.title, 'Run action “Save” on work item w1');
  assert.deepEqual(act.lines.slice(0, 3), ['A/B = v', 'New row in Companies/Company:', '   Id = 1']);
  assert.ok(act.lines[3].length < 300, 'line shortened');
  assert.ok(act.raw.includes(long), 'raw keeps the full value');

  const stringFields = approvalCard('work_item_action', { workItem: 'w', action: 'a', fields: '{"X":"1"}' }, 'en', 500);

  assert.deepEqual(stringFields.lines, ['X = 1']);
  assert.deepEqual(approvalCard('discard_push', { environment: 'e', version: 'v9' }, 'en', 500).lines, ['version: v9']);
});

test('titles never show ids', async () => {
  const { approvalCard } = await import('../src/agent/approval-card.ts');
  const id = '358deb9f-121e-42b1-b4a7-19f0c0a35695';

  assert.doesNotMatch(approvalCard('start_work_item', { process: id, step: 'Ayarlar' }, 'tr', 1000).title, /358deb9f/);
  assert.doesNotMatch(approvalCard('work_item_action', { workItem: id, action: 'Kaydet' }, 'tr', 1000).title, /358deb9f/);
});
