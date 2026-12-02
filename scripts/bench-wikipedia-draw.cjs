'use strict';

// Start `python -m trendlab serve --port 8765` before running this benchmark.
// Reports the cost of one treemap draw with 1000 synthetic tiles.
// Tiles are 70x32 so the current label policy still draws labels on them.
const { chromium } = require('playwright');

const base = process.env.TRENDLAB_PREVIEW_URL || 'http://127.0.0.1:8765';
const TILES = 1000;
const WARMUPS = 5;
const RUNS = 25;

async function bench() {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
    page.setDefaultTimeout(20000);
    await page.goto(base, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.wikipediaMap?.data);

    const callsPerDraw = await page.evaluate(tileCount => {
      const map = window.wikipediaMap;
      // 70x32 keeps tiles above the 64x30 label threshold, so wrapped labels
      // and the views/change policy are part of the measured draw.
      const columns = 20;
      const rw = 70;
      const rh = 32;
      const period = index => ({
        views: 100 + index, previousViews: 90 + index, delta: 10,
        changePct: 11.1, status: 'comparable'
      });
      map.rects = Array.from({ length: tileCount }, (_, index) => {
        const label = 'Article ' + index;
        return {
          article: { title: label, label,
            windows: { '1': period(index), '7': period(index), '30': period(index) } },
          weight: 1000 + index,
          rx: (index % columns) * rw, ry: Math.floor(index / columns) * rh, rw, rh
        };
      });
      map.days = 1;
      map.hovered = null;

      const native = window.getComputedStyle;
      let calls = 0;
      window.getComputedStyle = function (...args) {
        calls += 1;
        return native.apply(this, args);
      };
      try {
        map.draw();
        return calls;
      } finally {
        window.getComputedStyle = native;
      }
    }, TILES);

    await page.evaluate(({ warmups, runs }) => {
      for (let index = 0; index < warmups; index++) window.wikipediaMap.draw();
      window.__drawTimes = [];
      for (let index = 0; index < runs; index++) {
        const start = performance.now();
        window.wikipediaMap.draw();
        window.__drawTimes.push(performance.now() - start);
      }
    }, { warmups: WARMUPS, runs: RUNS });

    const times = await page.evaluate(() => window.__drawTimes);
    const sorted = [...times].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    const round = value => Math.round(value * 1000) / 1000;
    const hover = await page.evaluate(async () => {
      const map = window.wikipediaMap;
      const first = map.rects[0], second = map.rects[1];
      map.hovered = null;
      let draws = 0;
      const real = map.draw.bind(map);
      map.draw = () => { draws += 1; real(); };
      const frame = () => new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const move = rect => {
        const bounds = map.canvas.getBoundingClientRect();
        map.canvas.dispatchEvent(new MouseEvent('mousemove', {
          clientX: bounds.left + rect.rx + rect.rw / 2,
          clientY: bounds.top + rect.ry + rect.rh / 2, bubbles: true
        }));
      };
      try {
        move(first); await frame();
        const base = draws;
        move(first); await frame();
        const sameTileDraws = draws - base;
        move(second); await frame();
        return { sameTileDraws, newTileDraws: draws - base - sameTileDraws };
      } finally {
        map.draw = real;
      }
    });
    console.log(JSON.stringify({
      tiles: TILES,
      tileSize: '70x32',
      callsPerDraw,
      medianMs: round(median),
      minMs: round(sorted[0]),
      maxMs: round(sorted.at(-1)),
      ...hover
    }, null, 2));
  } finally {
    await browser.close();
  }
}

bench().catch(error => { console.error(error); process.exitCode = 1; });
