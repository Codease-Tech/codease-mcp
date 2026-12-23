import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadSystemPrompt } from '../src/agent/system-prompt.ts';

function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'knowledge-prompt-'));

  mkdirSync(join(dir, 'ortamlar'));
  writeFileSync(join(dir, 'SKILL.md'), '# CodEase\nMetropol uses the leave process.\n');
  writeFileSync(join(dir, 'ortamlar', 'metropol.md'), '# Metropol\n');

  return dir;
}

test('prompt: SKILL.md goes through the anonymizer and the new instruction block is present', () => {
  const dir = fixture();

  try {
    const prompt = loadSystemPrompt(dir, 'en', null, () => {}, join(dir, 'anonim.json'));

    assert.match(prompt, /Firma A/);
    assert.doesNotMatch(prompt, /Metropol/);
    assert.match(prompt, /find_examples/);
    assert.match(prompt, /\[teyit edilmedi\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prompt: a missing SKILL.md warns and returns the base prompt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'knowledge-prompt-'));
  const warnings: string[] = [];

  try {
    const prompt = loadSystemPrompt(dir, 'en', null, (m) => warnings.push(m));

    assert.equal(warnings.length, 1);
    assert.match(prompt, /find_examples/);
    assert.doesNotMatch(prompt, /---\n\n#/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prompt: the folder and its SKILL.md give identical output', () => {
  const dir = fixture();

  try {
    const alias = join(dir, 'anonim.json');

    assert.equal(loadSystemPrompt(dir, 'en', null, () => {}, alias), loadSystemPrompt(join(dir, 'SKILL.md'), 'en', null, () => {}, alias));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
