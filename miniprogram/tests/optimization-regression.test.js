const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function runTests() {
  // 1. project.config.json packOptions.ignore
  const projectCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'project.config.json'), 'utf8'));
  const ignoreList = (projectCfg.packOptions && projectCfg.packOptions.ignore) || [];
  assert(ignoreList.length >= 8, 'packOptions.ignore should exclude non-runtime directories/files');
  const ignoreValues = ignoreList.map((item) => item.value);
  assert(ignoreValues.includes('docs'), 'packOptions.ignore should exclude docs');
  assert(ignoreValues.includes('tests'), 'packOptions.ignore should exclude tests');
  assert(ignoreValues.includes('images/icons'), 'packOptions.ignore should exclude images/icons');

  // 2. app.json lazyCodeLoading & subpackages
  const appJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
  assert.strictEqual(appJson.lazyCodeLoading, 'requiredComponents', 'lazyCodeLoading must be requiredComponents');
  assert(Array.isArray(appJson.subpackages) && appJson.subpackages.length >= 1, 'subpackages should be configured');
  const researchPkg = appJson.subpackages.find((p) => p.root === 'packageResearch');
  assert(researchPkg, 'packageResearch subpackage should exist');
  assert(researchPkg.pages.includes('data-sources/data-sources'), 'data-sources should be in packageResearch');
  assert(researchPkg.pages.includes('data-quality/data-quality'), 'data-quality should be in packageResearch');
  assert(researchPkg.pages.includes('health-journal/health-journal'), 'health-journal should be in packageResearch');
  assert(appJson.pages.includes('pages/nutrition-detail/nutrition-detail'), 'nutrition-detail must remain in main package');
  assert.strictEqual(appJson.window.navigationBarBackgroundColor, '#12372B', 'unified deep forest green nav bar');

  // 3. utils/date.js parseSafeDate (iOS WebKit safety)
  const { parseSafeDate } = require('../utils/date');
  const d1 = parseSafeDate('2026-11-28 18:30:00');
  assert(d1 instanceof Date && !Number.isNaN(d1.getTime()), 'space-separated datetime should parse safely');
  assert.strictEqual(d1.getFullYear(), 2026);
  assert.strictEqual(d1.getMonth(), 10);
  assert.strictEqual(d1.getDate(), 28);
  assert.strictEqual(d1.getHours(), 18);
  assert.strictEqual(d1.getMinutes(), 30);

  const d2 = parseSafeDate('2026-11-28');
  assert(d2 instanceof Date && !Number.isNaN(d2.getTime()), 'pure date string should parse safely');
  assert.strictEqual(d2.getFullYear(), 2026);
  assert.strictEqual(d2.getMonth(), 10);
  assert.strictEqual(d2.getDate(), 28);

  assert.strictEqual(parseSafeDate('invalid-date'), null, 'invalid date returns null');
  assert.strictEqual(parseSafeDate(''), null, 'empty date returns null');

  // 4. utils/swr-cache.js read/write/expiry/clear
  const storage = new Map();
  global.wx = {
    getStorageSync(key) {
      return storage.has(key) ? storage.get(key) : '';
    },
    setStorageSync(key, val) {
      storage.set(key, val);
    },
    removeStorageSync(key) {
      storage.delete(key);
    },
    getStorageInfoSync() {
      return { keys: Array.from(storage.keys()) };
    },
  };
  const swr = require('../utils/swr-cache');
  swr.writeSnapshot('dashboard:today', { score: 88 });
  const snap = swr.readSnapshot('dashboard:today', 60 * 1000);
  assert(snap && snap.score === 88, 'swr-cache should read back fresh snapshot');
  assert.strictEqual(swr.readSnapshot('dashboard:today', -1), null, 'expired snapshot should return null');
  swr.clearAllSnapshots();
  assert.strictEqual(swr.readSnapshot('dashboard:today', 60 * 1000), null, 'clearAllSnapshots should purge snapshots');
  delete global.wx;

  // 5. Components existence & Canvas 2D / lazy glossary modal
  const radarWxml = fs.readFileSync(path.join(ROOT, 'components/radar-chart/radar-chart.wxml'), 'utf8');
  assert(radarWxml.includes('type="2d"'), 'radar-chart must use Canvas 2D');
  const indexWxml = fs.readFileSync(path.join(ROOT, 'pages/index/index.wxml'), 'utf8');
  assert(indexWxml.includes('<glossary-modal wx:if="{{showGlossaryModal}}"'), 'glossary-modal must be lazily mounted');
  assert(indexWxml.includes('<radar-chart'), 'index.wxml must use radar-chart component');
  assert(!indexWxml.includes('canvas-id="readinessRadar"'), 'legacy Canvas 1.0 canvas-id must be removed');

  // 6. Zero backdrop-filter across all page wxss
  const wxssFiles = [
    'pages/index/index.wxss',
    'pages/trends/trends.wxss',
    'pages/nutrition/nutrition.wxss',
    'pages/nutrition-detail/nutrition-detail.wxss',
    'pages/ai/ai.wxss',
    'pages/settings/settings.wxss',
  ];
  for (const rel of wxssFiles) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert(!/backdrop-filter/i.test(content), `${rel} should not contain backdrop-filter`);
  }

  // 7. Trends bar tap wiring & 7/14/30 range switcher
  const trendsWxml = fs.readFileSync(path.join(ROOT, 'pages/trends/trends.wxml'), 'utf8');
  assert(trendsWxml.includes('bindtap="selectDayRange"'), 'trends should have day range switcher');
  assert(trendsWxml.includes('bindtap="onBarTap"'), 'trends bars should support tap inspection');

  console.log('optimization-regression.test.js PASSED');
}

runTests();
