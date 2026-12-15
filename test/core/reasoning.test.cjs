'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeReasoning, reasoningLabel, reasoningUsage } = require('../../src/core/web-providers.cjs');

test('Gemini and DeepSeek accept only their own native reasoning values', () => {
  assert.equal(normalizeReasoning('低', 'chat', 'gemini'), 'low');
  assert.equal(normalizeReasoning('high', 'chat', 'gemini'), 'high');
  assert.equal(normalizeReasoning('开', 'chat', 'deepseek'), 'on');
  assert.equal(normalizeReasoning('off', 'chat', 'deepseek'), 'off');
  for (const [provider, bad] of [['gemini', 'on'], ['gemini', 'xhigh'], ['deepseek', 'high'], ['chatgpt', 'low']])
    assert.throws(() => normalizeReasoning(bad, 'chat', provider), /用法/);
  assert.throws(() => normalizeReasoning('high', 'work', 'gemini'), /用法/);
});

test('retired numbered tiers never silently select a different model', () => {
  for (const value of ['4', 'tier-6']) assert.throws(() => normalizeReasoning(value), /用法.*admin reasoning/);
  assert.match(reasoningLabel('tier-4'), /旧.*4.*重新/);
  assert.doesNotMatch(reasoningUsage('chat'), /1–9/);
  assert.equal(reasoningLabel('instant'), '即时');
  assert.equal(reasoningLabel('pro'), 'Pro');
});

test('the named ChatGPT Light and Max levels stay distinct from Instant and other providers', () => {
  for (const [alias, level] of [['即时', 'instant'], ['轻度', 'light'], ['极高', 'xhigh'], ['最高', 'max']]) {
    assert.equal(normalizeReasoning(alias, 'chat'), level);
    assert.match(reasoningUsage('chat'), new RegExp(level));
  }
  for (const level of ['light', 'max']) {
    assert.throws(() => normalizeReasoning(level, 'work'), /用法/);
    assert.throws(() => normalizeReasoning(level, 'chat', 'gemini'), /用法/);
  }
});
