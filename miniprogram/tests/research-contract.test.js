const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const date = require('../utils/date.js')
const journal = require('../packageResearch/journal.js')
const view = require('../utils/research-view.js')
const plain = value => JSON.parse(JSON.stringify(value))

function apiHarness() {
  let now = 0
  let timerId = 0
  const timers = new Map()
  const calls = []
  const storage = {}
  let respond = async () => ({ id: 'saved', day: '2026-10-15', research_status: 'queued' })
  const sandbox = {
    module: { exports: {} }, Map, console,
    Date: class extends Date { static now() { return now } },
    require: () => ({ request: options => { calls.push(plain(options)); return respond(options) } }),
    wx: { getStorageSync: key => plain(storage[key] || null), setStorageSync: (key, value) => { storage[key] = plain(value) }, removeStorageSync: key => { delete storage[key] } },
    setTimeout: (fn, delay) => { const id = ++timerId; timers.set(id, { fn, due: now + delay }); return id },
    clearTimeout: id => timers.delete(id)
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../utils/research.js'), 'utf8'), sandbox)
  return { api: sandbox.module.exports, calls, storage, timers,
    respond: handler => { respond = handler },
    async advance(ms) {
      now += ms
      for (const [id, timer] of [...timers]) if (timer.due <= now) { timers.delete(id); await timer.fn() }
    }
  }
}
function pageHarness(filename, replacements, wxOverrides = {}) {
  let definition
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', filename), 'utf8'), {
    Page: value => { definition = value },
    require: value => replacements[value] || require(path.resolve(__dirname, '..', path.dirname(filename), value)),
    wx: { pageScrollTo() {}, showModal(options) { options.success?.({ confirm: true }) }, ...wxOverrides },
    console, Date, Map, Set
  })
  const page = { ...definition, data: plain(definition.data), setData(patch) { Object.assign(this.data, patch) } }
  return page
}
const draft = { typeIndex: 0, methodIndex: 0, day: '2026-10-15', time: '08:00', value: '70', notes: '' }
const now = new Date('2026-10-16T01:00:00Z')

async function main() {
  assert.deepEqual(date.getResearchClock(new Date('2026-10-15T15:59:00Z')), { day: '2026-10-15', time: '23:59' })
  assert.deepEqual(date.getResearchClock(new Date('2026-10-15T16:00:00Z')), { day: '2026-10-16', time: '00:00' })
  assert.equal(date.shiftResearchDay('2026-10-01', -1), '2026-09-30')
  assert.equal(date.shiftResearchDay('2026-01-01', -1), '2025-12-31')
  assert.throws(() => date.researchOccurredAt('2026-02-30', '08:00', now))
  assert.throws(() => date.researchOccurredAt('2026-10-16', '09:01', now), /未来/)
  assert.throws(() => date.researchOccurredAt('2026-10-15', '25:00', now))

  const bp = journal.buildJournal({ ...draft, typeIndex: 1, value: '120', secondaryValue: '80', supersedesId: 'old' }, now)
  assert.deepEqual(bp.measurements.map(item => [item.code, item.unit]), [['blood_pressure_systolic', 'mmHg'], ['blood_pressure_diastolic', 'mmHg']])
  assert.equal(bp.supersedes_id, 'old')
  const fatigue = journal.buildJournal({ ...draft, typeIndex: 4, value: '0' }, now)
  assert.equal(fatigue.measurements[0].value, 0)
  assert.throws(() => journal.buildJournal({ ...draft, value: '' }, now))
  assert.throws(() => journal.buildJournal({ ...draft, typeIndex: 4, value: '11' }, now))
  assert.throws(() => journal.buildJournal({ ...draft, typeIndex: 6, label: '药物', dose: '2' }, now), /同时/)
  const lifestyle = journal.buildJournal({ ...draft, typeIndex: 8, label: '旅行', tags: '旅行，熬夜', severity: '0' }, now)
  assert.deepEqual(lifestyle.tags, ['旅行', '熬夜'])
  assert.equal(lifestyle.severity, 0)
  assert.equal(journal.journalView({ id: 'a', data: fatigue }).summary, '疲劳 0 分（0–10）')
  assert.equal(journal.journalView({ id: 'a', data: { ...bp, ended_at: '2026-10-16T08:00:00+08:00' } }).editable, false)
  assert.equal(journal.journalView({ id: 'a', data: { ...bp, measurements: [...bp.measurements, { code: 'unknown', value: 1 }] } }).editable, false)

  const catalog = view.catalogView({ datasets: [{ name: 'meals', source: 'nutrition', records: 0, recorded_days: null }], connections: { oura: { active: true, capabilities: { resilience: { available: false } } } }, materialization: { dirty_days: 0 }, metrics: { 'activity.steps': { unit: 'steps' } } })
  assert.equal(catalog.datasets[0].records, '0')
  assert.equal(catalog.datasets[0].recordedDays, '暂无记录')
  assert.equal(catalog.dirtyDays, '0')
  assert.equal(catalog.connections[0].status, '授权记录已启用')
  assert.equal(catalog.connections[0].capabilities[0].status, '此数据暂不可获取')
  assert.equal(view.dayView({ materialized: true, stale: true, quality: { nutrition: { complete_day_confirmed: true } } }).confirmed, false)
  assert.equal(view.dayView({ materialized: true, quality: { nutrition: { complete_day_confirmed: true, confirmation_outdated: true } } }).confirmed, false)

  const h = apiHarness()
  await h.api.getResearchCatalog(); await h.api.getResearchCatalog()
  assert.equal(h.calls.length, 2, 'catalog must bypass shared GET cache')
  await h.api.getResearchDays('2026-10-01', '2026-10-16')
  assert.deepEqual(h.calls.at(-1).data, { start: '2026-10-01', end: '2026-10-16' })
  await h.api.getJournalRecords('2026-10-01', '2026-10-16', 50)
  assert.deepEqual(h.calls.at(-1).data, { start: '2026-10-01', end: '2026-10-16', limit: 50, offset: 50 })
  await h.api.syncOura(30)
  assert.equal(h.calls.at(-1).url, '/api/v1/oura/sync?days=30&force=false')
  await assert.rejects(h.api.syncOura(31))
  h.respond(async () => { throw { code: 'TIMEOUT' } })
  const content = journal.buildJournal(draft, now)
  await assert.rejects(h.api.saveJournal('health', content))
  const first = h.calls.at(-1).data
  assert.ok(first.external_id)
  // 模拟应用重启：持久化操作由另一个模块实例恢复。
  const restart = apiHarness()
  Object.assign(restart.storage, h.storage)
  await restart.api.saveJournal('health', content)
  assert.deepEqual(restart.calls.at(-1).data, first)
  assert.equal(restart.api.getPendingJournal('health'), null)
  h.respond(async () => ({ id: 'saved', research_status: 'queued' }))
  await h.api.saveJournal('health', { ...content, notes: 'changed' })
  assert.notEqual(h.calls.at(-1).data.external_id, first.external_id)
  let finish
  h.respond(() => new Promise(resolve => { finish = resolve }))
  const saving = h.api.saveJournal('health', content)
  assert.equal(h.api.saveJournal('health', content), saving, 'double tap shares save')
  await assert.rejects(h.api.saveJournal('health', { ...content, notes: 'different' }))
  finish({ id: 'saved' }); await saving

  const poll = apiHarness()
  let requests = 0
  let updates = 0
  let latest
  const observer = poll.api.createDaysObserver({ range: () => ({ start: 'a', end: 'b' }), load: async () => { requests++; return { days: [{ stale: true }] } }, onUpdate: (_, state) => { updates++; latest = state }, onError: assert.fail })
  await observer.start()
  for (let i = 0; i < 12; i++) await poll.advance(5000)
  assert.equal(requests, 13)
  assert.equal(latest.expired, true)
  assert.equal(poll.timers.size, 0, 'polling ends after one minute')
  await observer.start(); observer.stop()
  const stoppedRequests = requests
  await poll.advance(5000)
  assert.equal(requests, stoppedRequests)
  let resolveLate
  const late = poll.api.createDaysObserver({ range: () => ({ start: 'a', end: 'b' }), load: () => new Promise(resolve => { resolveLate = resolve }), onUpdate: () => assert.fail('hidden page updated'), onError: assert.fail })
  const pending = late.start(); await Promise.resolve(); late.stop(); resolveLate({ days: [{ stale: true }] }); await pending
  assert.equal(poll.timers.size, 0)

  let recordsCall = 0
  let offset
  const page = pageHarness('packageResearch/health-journal/health-journal.js', {
    '../../utils/research.js': { getPendingJournal: () => null, createDaysObserver: () => ({ start() {}, stop() {} }), getJournalRecords: async (_, __, next) => {
      offset = next; recordsCall++
      return recordsCall === 1 ? { records: [{ id: 'a', data: content }], next_offset: 50 } : { records: [{ id: 'a', data: content }, { id: 'b', data: fatigue }], next_offset: null }
    }, saveJournal: async () => { throw { code: 409 } } }
  })
  page.onLoad(); page._visible = true
  await page.loadRecords(true); await page.loadMore()
  assert.equal(offset, 50)
  assert.equal(page.data.records.length, 2, 'pagination deduplicates IDs')
  page.editRecord({ currentTarget: { dataset: { id: 'a' } } })
  assert.equal(page.data.supersedesId, 'a')
  await page.save()
  assert.equal(page.data.conflict, true)
  assert.match(page.data.saveError, /最新/)
  page.onHide()
  const before = recordsCall; await page.loadRecords(); assert.equal(recordsCall, before)
  let syncCalls = 0
  let syncResolve
  let copied = ''
  const sourcePage = pageHarness('packageResearch/data-sources/data-sources.js', {
    '../../utils/research.js': {
      getResearchCatalog: async () => ({ datasets: [], connections: {} }),
      getOuraStatus: async () => ({ connected: false }),
      getOuraAuthUrl: async () => ({ auth_url: 'https://cloud.ouraring.com/oauth/authorize?state=fresh', state: 'fresh' }),
      syncOura: () => { syncCalls++; return new Promise(resolve => { syncResolve = resolve }) },
      getResearchDays: async () => ({ days: [] })
    }, '../../utils/request.js': { clearCache() {} }
  }, { setClipboardData(options) { copied = options.data; options.success() } })
  sourcePage.onLoad(); sourcePage.onShow(); await sourcePage.refresh()
  assert.equal(syncCalls, 0, 'onShow must not trigger a device sync')
  await sourcePage.copyAuthLink()
  assert.match(copied, /state=fresh/)
  assert.equal(sourcePage.data.connected, false, 'copying an OAuth URL is not a successful connection')
  const sync = sourcePage.performSync(7)
  await sourcePage.performSync(7)
  assert.equal(syncCalls, 1, 'duplicate sync tap is suppressed')
  syncResolve({ stats: { processed: 100 } }); await sync
  assert.doesNotMatch(sourcePage.data.syncMessage, /新增.*100/)

  const immediateStop = poll.api.createDaysObserver({ range: () => ({ start: 'a', end: 'b' }), load: () => assert.fail('request began after page exit'), onUpdate: assert.fail, onError: assert.fail })
  const immediatePromise = immediateStop.start(); immediateStop.stop(); await immediatePromise
  console.log('research-contract tests: ok (UTC+8, forms, idempotency, version conflict, pagination, bounded polling)')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
