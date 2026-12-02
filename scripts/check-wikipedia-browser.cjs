'use strict';

// Start `python -m trendlab serve --port 8765` before running this check.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const base = process.env.TRENDLAB_PREVIEW_URL || 'http://127.0.0.1:8765';
const dataDirectory = path.join(root, 'web/data/wikipedia');
const manifest = JSON.parse(fs.readFileSync(path.join(dataDirectory, 'manifest.json')));
const failures = [];

async function check() {
  const browser = await chromium.launch({ headless: true });
  let page;
  try {
    page = await browser.newPage({ viewport: { width: 1440, height: 1100 }, colorScheme: 'light' });
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => failures.push(error.message));
    await page.goto(base, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.wikipediaMap?.data);
    assert.match(await page.title(), /Wikipedia Attention Map/);
    assert.equal(await page.locator('#languageSelect option').count(), manifest.editions.length);
    let checks = 0;
    for (const edition of manifest.editions) {
      const exported = JSON.parse(fs.readFileSync(path.join(dataDirectory, edition.file)));
      await page.selectOption('#languageSelect', edition.language);
      await page.waitForFunction(language => window.wikipediaMap?.data?.meta.language === language, edition.language);
      for (const days of [1, 7, 30]) {
        await page.click('button[data-days="' + days + '"]');
        const expected = exported.articles.filter(a => Number.isFinite(a.windows[String(days)].views) && a.windows[String(days)].views > 0);
        const actual = await page.evaluate(() => ({
          language: window.wikipediaMap.data.meta.language,
          count: window.wikipediaMap.rects.length,
          views: window.wikipediaMap.selection.totalViews,
          weights: window.wikipediaMap.rects.map(r => r.weight),
          areas: window.wikipediaMap.rects.map(r => r.rw * r.rh),
          overflow: document.documentElement.scrollWidth > innerWidth
        }));
        assert.equal(actual.language, edition.language);
        assert.equal(actual.count, expected.length);
        assert.equal(actual.views, expected.reduce((n, a) => n + a.windows[String(days)].views, 0));
        assert.equal(actual.overflow, false);
        if (actual.weights.length > 1) {
          const ratio = actual.areas[0] / actual.areas.at(-1);
          const expectedRatio = actual.weights[0] / actual.weights.at(-1);
          assert.ok(Math.abs(ratio - expectedRatio) / expectedRatio < 1e-8);
        }
        checks++;
      }
      await page.click('button[data-days="1"]');
      const firstTitle = exported.articles[0].label;
      await page.fill('#searchInput', firstTitle);
      assert.ok((await page.evaluate(() => window.wikipediaMap.rects.length)) >= 1);
      await page.fill('#searchInput', 'no-matching-article-9f36b10d');
      assert.equal(await page.evaluate(() => window.wikipediaMap.rects.length), 0);
      assert.equal(await page.locator('#emptyState').isVisible(), true);
      await page.fill('#searchInput', '');
      await page.selectOption('#trendSelect', 'falling');
      assert.equal(await page.evaluate(() => window.wikipediaMap.rects.every(r => r.article.windows['1'].delta < 0)), true);
      await page.selectOption('#trendSelect', 'all');
    }
    await page.click('button[data-view="list"]');
    assert.equal(await page.locator('#listPanel').isVisible(), true);
    assert.ok(await page.locator('#articleRows button').count() > 0);
    await page.locator('#articleRows button').first().click();
    assert.equal(await page.locator('#articleDialog').isVisible(), true);
    assert.equal(await page.locator('#articleDialog').getAttribute('aria-describedby'), 'articlePeriod');
    assert.match(await page.locator('#articleLink').getAttribute('href'), /^https:\/\/[a-z-]+\.wikipedia.org\/wiki\//);
    assert.equal(await page.locator('#historyRows tr').count(), 60);
    assert.ok(await page.locator('#historyChart svg polyline').count() > 0);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#articleDialog').isVisible(), false);
    await page.click('button[data-view="map"]');
    await page.locator('#wikiCanvas').focus();
    await page.keyboard.press('ArrowRight');
    // ResizeObserver can relayout between keyboard selection and Enter.
    await page.evaluate(() => window.wikipediaMap.layout());
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#articleDialog').isVisible(), true);
    await page.click('#closeDialog');

    // Changing controls writes shareable params, and a reload restores them.
    const firstEdition = manifest.editions[0];
    await page.selectOption('#languageSelect', firstEdition.language);
    await page.waitForFunction(language => window.wikipediaMap?.data?.meta.language === language, firstEdition.language);
    await page.click('button[data-days="7"]');
    await page.selectOption('#trendSelect', 'falling');
    await page.click('button[data-view="list"]');
    const shared = new URL(page.url()).searchParams;
    assert.equal(shared.get('period'), '7');
    assert.equal(shared.get('show'), 'falling');
    assert.equal(shared.get('view'), 'list');
    assert.equal(shared.get('language'), firstEdition.language);
    assert.equal(shared.has('article'), false);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(language => window.wikipediaMap?.data?.meta.language === language, firstEdition.language);
    const restored = await page.evaluate(() => ({
      days: window.wikipediaMap.days,
      trend: document.getElementById('trendSelect').value,
      query: document.getElementById('searchInput').value,
      view: window.wikipediaMap.view,
      periodPressed: document.querySelector('button[data-days="7"]').getAttribute('aria-pressed'),
      viewPressed: document.querySelector('button[data-view="list"]').getAttribute('aria-pressed'),
      listVisible: !document.getElementById('listPanel').hidden
    }));
    assert.deepEqual(restored, { days: 7, trend: 'falling', query: '', view: 'list',
      periodPressed: 'true', viewPressed: 'true', listVisible: true });
    await page.click('button[data-view="map"]');
    await page.click('button[data-days="1"]');
    await page.selectOption('#trendSelect', 'all');

    // A deep link opens the exported article in the requested list view.
    const deepEdition = manifest.editions[0];
    const deepData = JSON.parse(fs.readFileSync(path.join(dataDirectory, deepEdition.file)));
    const falling = deepData.articles.find(article =>
      article.windows['7']?.views > 0 && article.windows['7']?.delta < 0);
    const deepArticle = falling || deepData.articles[0];
    const deepTrend = falling ? 'falling' : 'all';
    const deep = new URL(base);
    deep.searchParams.set('language', deepEdition.language);
    deep.searchParams.set('period', '7');
    deep.searchParams.set('show', deepTrend);
    deep.searchParams.set('view', 'list');
    deep.searchParams.set('q', deepArticle.label);
    deep.searchParams.set('article', deepArticle.title);
    const deepPage = await browser.newPage({ viewport: { width: 1440, height: 1100 }, colorScheme: 'light' });
    deepPage.setDefaultTimeout(12000);
    deepPage.on('pageerror', error => failures.push(error.message));
    try {
      await deepPage.goto(deep.toString(), { waitUntil: 'networkidle' });
      await deepPage.waitForFunction(() => window.wikipediaMap?.data);
      await deepPage.waitForFunction(() => document.getElementById('articleDialog').open);
      const deepState = await deepPage.evaluate(() => ({
        language: window.wikipediaMap.data.meta.language,
        days: window.wikipediaMap.days,
        trend: document.getElementById('trendSelect').value,
        query: document.getElementById('searchInput').value,
        view: window.wikipediaMap.view,
        listVisible: !document.getElementById('listPanel').hidden,
        mapHidden: document.getElementById('mapStage').hidden,
        dialog: document.getElementById('articleDialog').open,
        title: document.getElementById('articleTitle').textContent
      }));
      assert.equal(deepState.language, deepEdition.language);
      assert.equal(deepState.days, 7);
      assert.equal(deepState.trend, deepTrend);
      assert.equal(deepState.query, deepArticle.label);
      assert.equal(deepState.view, 'list');
      assert.equal(deepState.listVisible, true);
      assert.equal(deepState.mapHidden, true);
      assert.equal(deepState.dialog, true);
      assert.equal(deepState.title, deepArticle.label);
      assert.ok(await deepPage.locator('#articleRows button').count() > 0,
        'The deep-linked article survives the requested filter');
      assert.equal(new URL(deepPage.url()).searchParams.get('article'), deepArticle.title);
    } finally {
      await deepPage.close();
    }

    fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
    // The share button copies the current deep link; the OS clipboard stays untouched.
    await page.evaluate(() => {
      window.__copiedLink = null;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async text => { window.__copiedLink = text; } }
      });
    });
    await page.click('#shareView');
    await page.waitForFunction(() => document.getElementById('shareStatus').textContent === 'Link copied');
    assert.equal(await page.evaluate(() => window.__copiedLink === location.href), true);
    assert.match(await page.evaluate(() => window.__copiedLink), /language=/);
    assert.equal(await page.locator('#shareView').isEnabled(), true);
    await page.waitForFunction(() => document.getElementById('shareStatus').textContent === '',
      null, { timeout: 5000 });

    await page.screenshot({ path: path.join(root, 'logs/wikipedia-desktop.png'), fullPage: true });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.screenshot({ path: path.join(root, 'logs/wikipedia-dark.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.ok(await page.evaluate(() => window.wikipediaMap.rects.length) > 0);
    await page.screenshot({ path: path.join(root, 'logs/wikipedia-mobile.png'), fullPage: true });

    // An unavailable edition must not leave the old edition's tiles under its name.
    if (manifest.editions.length > 1) {
      const unavailable = manifest.editions.find(e => e.language !== new URL(page.url()).searchParams.get('language'));
      await page.route('**/' + unavailable.file, route => route.abort('failed'));
      await page.selectOption('#languageSelect', unavailable.language);
      await page.waitForFunction(() => document.getElementById('status').classList.contains('error'));
      await page.evaluate(() => window.wikipediaMap.layout());
      assert.equal(await page.evaluate(() => window.wikipediaMap.data), null);
      assert.equal(await page.evaluate(() => window.wikipediaMap.rects.length), 0);
    }
    assert.deepEqual(failures, []);
    console.log(JSON.stringify({ status: 'passed', editions: manifest.editions.map(e => e.language),
      editionPeriodChecks: checks, checks: ['pageview totals', 'exact area ratios', 'edition switching',
        'periods', 'search', 'empty state', 'trend filters', 'list', 'inspector', 'keyboard',
        'history', 'shareable URL state', 'deep link state', 'share link', 'dialog description',
        'light/dark', 'mobile overflow', 'failed edition isolation'], pageErrors: failures }, null, 2));
  } catch (error) {
    if (page) {
      console.error('Browser failure context:', JSON.stringify({
        url: page.url(), pageErrors: failures,
        status: await page.locator('#status').textContent().catch(() => null),
        overflow: await page.evaluate(() => [...document.querySelectorAll('body *')]
          .filter(element => element.getBoundingClientRect().right > innerWidth + 1)
          .slice(0, 12).map(element => ({ tag: element.tagName, id: element.id,
            className: element.className, right: element.getBoundingClientRect().right,
            width: element.getBoundingClientRect().width })))
      }));
      await page.screenshot({ path: path.join(root, 'logs/wikipedia-browser-failure.png'), fullPage: true });
    }
    throw error;
  } finally {
    await browser.close();
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
