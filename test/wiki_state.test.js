'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Wiki = require('../web/js/wiki-metrics');

const defaults = { language: null, days: 1, trend: 'all', query: '', view: 'map', article: null };

function params(search) { return new URLSearchParams(search); }

test('URL state defaults to the map view for an empty search', () => {
  assert.deepEqual(Wiki.readState(''), defaults);
  assert.deepEqual(Wiki.readState('?'), defaults);
});

test('URL state rejects invalid values instead of trusting them', () => {
  const state = Wiki.readState('?language=EN!&period=14&show=sideways&view=grid');
  assert.deepEqual(state, defaults);
  assert.equal(Wiki.readState('?language=en').language, 'en');
  assert.equal(Wiki.readState('?language=zh-min-nan').language, 'zh-min-nan');
  for (const days of [1, 7, 30]) assert.equal(Wiki.readState('?period=' + days).days, days);
  for (const trend of ['all', 'rising', 'falling', 'zero_baseline']) {
    assert.equal(Wiki.readState('?show=' + trend).trend, trend);
  }
  assert.equal(Wiki.readState('?view=list').view, 'list');
});

test('URL state round-trips every non-default field', () => {
  const state = { language: 'vi', days: 7, trend: 'falling', query: 'đọc sách', view: 'list', article: 'Tình_dục_với_động_vật' };
  assert.deepEqual(Wiki.readState(Wiki.writeState('', state)), state);
  const serialized = params(Wiki.writeState('', state));
  assert.equal(serialized.get('period'), '7');
  assert.equal(serialized.get('show'), 'falling');
  assert.equal(serialized.get('view'), 'list');
  assert.equal(serialized.get('q'), 'đọc sách');
  assert.equal(serialized.get('article'), 'Tình_dục_với_động_vật');
});

test('writing defaults removes known params but keeps unknown ones', () => {
  const search = 'period=7&show=falling&q=word&view=list&article=Title&language=vi&utm_source=test&page=2';
  const written = Wiki.writeState(search, defaults);
  const result = params(written);
  for (const key of ['period', 'show', 'q', 'view', 'article']) {
    assert.equal(result.has(key), false, key + ' should be removed at its default');
  }
  assert.equal(result.get('utm_source'), 'test');
  assert.equal(result.get('page'), '2');
  assert.equal(result.get('language'), 'vi');
});

test('language is written only when present and otherwise left untouched', () => {
  assert.equal(params(Wiki.writeState('', { language: 'en' })).get('language'), 'en');
  assert.equal(params(Wiki.writeState('language=vi', { language: '' })).get('language'), 'vi');
  assert.equal(params(Wiki.writeState('language=vi', { language: null })).get('language'), 'vi');
  assert.equal(params(Wiki.writeState('language=vi', { language: 'en' })).get('language'), 'en');
});

test('query and article are capped and articles are trimmed', () => {
  assert.equal(Wiki.readState('?q=' + 'a'.repeat(250)).query.length, 200);
  assert.equal(Wiki.readState('?article=' + encodeURIComponent('  ' + 'b'.repeat(350) + '  ')).article, 'b'.repeat(300));
  assert.equal(Wiki.readState('?article=' + encodeURIComponent('   ')).article, null);
  assert.equal(params(Wiki.writeState('', { query: 'c'.repeat(250) })).get('q').length, 200);
  assert.equal(params(Wiki.writeState('', { article: '  ' + 'd'.repeat(350) + '  ' })).get('article'), 'd'.repeat(300));
});
