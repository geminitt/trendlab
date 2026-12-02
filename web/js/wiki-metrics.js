'use strict';

const WikiMetrics = (() => {
  const VIEW_DEFAULTS = Object.freeze({ days: 1, trend: 'all', query: '', view: 'map', article: null });
  const DAYS = [1, 7, 30];
  const TRENDS = ['all', 'rising', 'falling', 'zero_baseline'];
  const LANGUAGE = /^[a-z][a-z0-9-]{0,30}$/;

  function windowFor(article, days) { return article.windows?.[String(days)] || null; }

  function readState(search = '') {
    const params = new URLSearchParams(search);
    const language = params.get('language') || '';
    const days = Number(params.get('period'));
    const trend = params.get('show') || '';
    const article = (params.get('article') || '').trim().slice(0, 300);
    return {
      language: LANGUAGE.test(language) ? language : null,
      days: DAYS.includes(days) ? days : VIEW_DEFAULTS.days,
      trend: TRENDS.includes(trend) ? trend : VIEW_DEFAULTS.trend,
      query: (params.get('q') || '').slice(0, 200),
      view: params.get('view') === 'list' ? 'list' : VIEW_DEFAULTS.view,
      article: article || null
    };
  }

  function writeState(search = '', state = {}) {
    const params = new URLSearchParams(search);
    const next = { ...VIEW_DEFAULTS, ...state };
    if (next.days === VIEW_DEFAULTS.days) params.delete('period');
    else params.set('period', String(next.days));
    if (next.trend === VIEW_DEFAULTS.trend) params.delete('show');
    else params.set('show', next.trend);
    if (!next.query) params.delete('q');
    else params.set('q', String(next.query).slice(0, 200));
    if (next.view === VIEW_DEFAULTS.view) params.delete('view');
    else params.set('view', next.view);
    const article = typeof next.article === 'string' ? next.article.trim().slice(0, 300) : '';
    if (!article) params.delete('article');
    else params.set('article', article);
    // An absent language leaves the current selection untouched.
    if (state.language) params.set('language', state.language);
    return params.toString();
  }

  function select(articles, days, search = '', trend = 'all') {
    // Source titles use underscores; labels use spaces. Accept either.
    const needle = search.toLocaleLowerCase().trim().replace(/_/g, ' ');
    const matches = articles.filter(article => {
      if (needle && !article.label.toLocaleLowerCase().includes(needle)) return false;
      const period = windowFor(article, days);
      if (trend === 'rising' && !(period?.delta > 0)) return false;
      if (trend === 'falling' && !(period?.delta < 0)) return false;
      if (trend === 'zero_baseline' && period?.status !== 'zero_baseline') return false;
      return true;
    });
    const items = matches.map(article => ({ article, weight: windowFor(article, days)?.views }))
      .filter(item => Number.isFinite(item.weight) && item.weight > 0)
      .sort((a, b) => b.weight - a.weight || a.article.title.localeCompare(b.article.title));
    return { items, matches,
      totalViews: items.reduce((total, item) => total + item.weight, 0),
      missing: matches.filter(a => !Number.isFinite(windowFor(a, days)?.views)).length,
      zero: matches.filter(a => windowFor(a, days)?.views === 0).length,
      rising: matches.filter(a => windowFor(a, days)?.delta > 0).length,
      falling: matches.filter(a => windowFor(a, days)?.delta < 0).length,
      incomparable: matches.filter(a => windowFor(a, days)?.status !== 'comparable').length };
  }

  function color(period) {
    if (!Number.isFinite(period?.changePct)) return '#53636a';
    const value = Math.max(-100, Math.min(100, period.changePct)) / 100;
    const neutral = [104, 112, 104];
    const end = value >= 0 ? [38, 121, 84] : [183, 72, 60];
    return 'rgb(' + neutral.map((v, i) => Math.round(v + (end[i] - v) * Math.abs(value))).join(',') + ')';
  }

  function changeLabel(period) {
    if (!period || period.status === 'missing_history') return 'Prior comparison unavailable';
    if (period.status === 'zero_baseline') return 'Zero prior views';
    if (!Number.isFinite(period.changePct)) return 'Prior comparison unavailable';
    return (period.changePct > 0 ? '+' : '') + new Intl.NumberFormat('en-US', {
      maximumFractionDigits: 1 }).format(period.changePct) + '%';
  }

  function ellipsize(text, maxWidth, measure) {
    let value = text;
    while (value.length && measure(value + '…') > maxWidth) value = value.slice(0, -1);
    return value ? value + '…' : (measure('…') <= maxWidth ? '…' : '');
  }

  // Wraps a tile label on word boundaries. The last fitting line gains an
  // ellipsis when its next word does not fit and words remain. A single word
  // that is too wide is truncated. `measure` returns the width of a string.
  function wrapLabel(text, maxWidth, measure, maxLines = 2) {
    const words = String(text ?? '').trim().split(/\s+/).filter(Boolean);
    const lines = [];
    const limit = Math.max(0, Math.floor(maxLines));
    if (!words.length || !limit || !(maxWidth > 0)) return lines;
    let index = 0;
    while (index < words.length && lines.length < limit) {
      const lastLine = lines.length === limit - 1;
      let line = words[index];
      if (measure(line) > maxWidth) {
        const clipped = ellipsize(line, maxWidth, measure);
        if (clipped) lines.push(clipped);
        break;
      }
      index += 1;
      while (index < words.length) {
        const candidate = line + ' ' + words[index];
        if (measure(candidate) > maxWidth) break;
        line = candidate;
        index += 1;
      }
      if (index < words.length && lastLine) {
        const clipped = ellipsize(line, maxWidth, measure);
        if (clipped) lines.push(clipped);
        break;
      }
      lines.push(line);
    }
    return lines;
  }

  function validateManifest(data) {
    if (data?.schemaVersion !== 1 || !Array.isArray(data.editions) || !data.editions.length) {
      throw new Error('No Wikipedia editions have been exported yet.');
    }
    const seen = new Set();
    for (const edition of data.editions) {
      if (!/^[a-z][a-z0-9-]{0,30}$/.test(edition.language) || seen.has(edition.language) ||
          !new RegExp('^' + edition.language + '-\\d{4}-\\d{2}-\\d{2}-[a-f0-9]{12}\\.json$').test(edition.file)) {
        throw new Error('Invalid edition manifest.');
      }
      seen.add(edition.language);
    }
    return data;
  }

  function validateDataset(data, edition) {
    if (data?.schemaVersion !== 1 || data.meta?.language !== edition.language ||
        data.meta?.project !== edition.language + '.wikipedia.org' ||
        data.meta?.endDate !== edition.endDate || !Array.isArray(data.articles)) {
      throw new Error('The dataset does not match the selected edition and date.');
    }
    for (const article of data.articles) {
      if (typeof article.title !== 'string' || typeof article.label !== 'string' ||
          !Array.isArray(article.history) || !article.windows ||
          !article.url.startsWith('https://' + edition.language + '.wikipedia.org/wiki/') ||
          !article.source?.url?.startsWith('https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/')) {
        throw new Error('Invalid article source record.');
      }
    }
    return data;
  }

  // A slow prior edition response must never replace a newer selection.
  class EditionLoader {
    constructor(fetcher = fetch) {
      this.fetcher = (...args) => fetcher(...args);
      this.generation = 0;
    }
    async load(edition) {
      const generation = ++this.generation;
      this.controller?.abort();
      this.controller = new AbortController();
      try {
        const response = await this.fetcher('data/wikipedia/' + edition.file,
          { signal: this.controller.signal });
        if (!response.ok) throw new Error('Dataset request failed: HTTP ' + response.status);
        const data = validateDataset(await response.json(), edition);
        return generation === this.generation ? data : null;
      } catch (error) {
        if (generation !== this.generation) return null;
        throw error;
      }
    }
  }

  return { VIEW_DEFAULTS, readState, writeState, windowFor, select, color, changeLabel,
    wrapLabel, validateManifest, validateDataset, EditionLoader };
})();
if (typeof window !== 'undefined') window.WikiMetrics = WikiMetrics;
if (typeof module !== 'undefined' && module.exports) module.exports = WikiMetrics;
