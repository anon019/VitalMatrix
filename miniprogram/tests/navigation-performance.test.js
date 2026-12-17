const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { formatLocalDate, getResearchClock, shiftResearchDay } = require('../utils/date')
const cache = require('../utils/swr-cache')
const storage = new Map()
const app = { globalData: { isLoggedIn: true }, whenAuthenticated: async () => ({ loginAt: app.globalData.loginAt }) }
let calls, visits, prompts, notices, resetNetwork
global.getApp = () => app
global.wx = {
  getAccountInfoSync: () => ({ miniProgram: { envVersion: 'trial' } }),
  getStorageSync: key => storage.get(key),
  setStorageSync: (key, value) => storage.set(key, value),
  getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
  removeStorageSync: key => storage.delete(key),
  request: options => calls.push(options),
  navigateTo: options => visits.push(options),
  showModal: options => prompts.push(options),
  showToast: options => notices.push(options.title),
  onNetworkStatusChange: callback => { resetNetwork = callback },
  showLoading() {}, hideLoading() {}, stopPullDownRefresh() {}
}
const api = require('../utils/request')
const research = require('../utils/research')
const routes = require('../utils/api-route')
const next = () => new Promise(resolve => setImmediate(resolve))
const respond = (call, data, statusCode = 200) =>
  call.success({ statusCode, data, header: { 'X-Health-Route': 'direct' } })
const last = path => calls.findLast(request => request.url.endsWith(path))
const login = id => {
  app.globalData.loginAt = id
  storage.set('authSessionV2', {
    access_token: 'demo-' + id, auth_mode: 'fixed_miniprogram', login_at: id, expires_at: Date.now() + 86400000
  })
}

function page(name) {
  let definition
  global.Page = d => { definition = d }
  const dir = ['health-journal', 'data-quality', 'data-sources'].includes(name) ? 'packageResearch' : 'pages'
  const path = require.resolve(`../${dir}/${name}/${name}.js`)
  delete require.cache[path]
  require(path)
  return {
    ...definition, data: structuredClone(definition.data), _isActive: true, _visible: true,
    _viewLoginAt: 101, patches: [],
    setData(patch, done) {
      this.patches.push(patch)
      for (const [key, value] of Object.entries(patch)) {
        const parts = key.replace(/\[(\d+)\]/g, '.$1').split('.')
        const field = parts.pop()
        const obj = parts.reduce((target, part) => target[part], this.data)
        obj[field] = value
      }
      done?.()
    }
  }
}
beforeEach(() => {
  calls = []
  visits = []
  notices = []
  prompts = []
  api.clearAllCache()
  storage.clear()
  app.globalData = { isLoggedIn: true }
  login(101)
  resetNetwork?.()
})

test('home shares only dated advice from the same session, manual refresh and late sessions remain isolated', async () => {
  const day = formatLocalDate()
  const home = api.getDashboardTodayBundle()
  await next()
  assert.deepEqual(calls[0].data, { mobile: true })
  const recommendation = { summary: 'fixture', requested_date: day, source_date: day, is_stale: false }
  respond(calls[0], { recommendation })
  await home
  assert.equal(await api.getTodayRecommendation(), recommendation)
  assert.equal(calls.length, 1)
  const stale = api.getTodayRecommendation(true)
  await next()
  login(202)
  const fresh = api.getTodayRecommendation()
  await next()
  assert.equal(calls.length, 3)
  respond(calls[2], { summary: 'next' })
  respond(calls[1], { summary: 'late' })
  await assert.rejects(stale, { code: 'SESSION_CHANGED' })
  await fresh
  assert.equal((await api.getTodayRecommendation()).summary, 'next')
  cache.writeSnapshot('index:today', { hasContent: true }, 101)
  assert.equal(cache.readSnapshot('index:today', 30000, 202), null)
  assert.equal(cache.readSnapshot('index:today', 30000, 101).hasContent, true)
})

test('a recent fallback keeps its date and label, invalid or old suggestions require a new read', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const day = formatLocalDate()
  const earlier = shiftResearchDay(day, -1)
  const home = api.getDashboardTodayBundle()
  await next()
  respond(calls[0], { recommendation: { summary: 'old', requested_date: day, source_date: earlier, is_stale: true } })
  await home
  const tab = page('ai')
  tab.setDates()
  await tab.loadData({ silent: true })
  assert.equal(tab.data.isStale, true)
  assert.equal(tab.data.sourceDate, earlier)
  assert.equal(calls.length, 1)
  t.mock.timers.tick(30001)
  const refresh = api.getTodayRecommendation()
  await next()
  respond(calls[1], { summary: 'fresh' })
  assert.equal((await refresh).summary, 'fresh')
})

test('single confirmation posts once without a null provider and uses the response despite an older read', async () => {
  const tab = page('ai')
  tab.setDates()
  const load = tab.loadData()
  await next()
  const action = tab.regenerate()
  await tab.regenerate()
  assert.equal(prompts.length, 1)
  prompts[0].success({ confirm: true })
  await next()
  const day = formatLocalDate()
  assert.equal(calls[1].method, 'POST')
  assert.deepEqual(calls[1].data, { date: day })
  respond(calls[1], { summary: 'new', requested_date: day, source_date: day, is_stale: false })
  await action
  respond(calls[0], { summary: 'old' })
  await load
  assert.equal(calls.length, 2)
  assert.equal(tab.data.summary, 'new')
  assert.equal(cache.readSnapshot('ai:today', 30000, 101).summary, 'new')
  assert.equal(tab.data.regenerating, false)
})

test('legacy generation response causes one read and no repeated generation', async () => {
  const tab = page('ai')
  const action = tab.regenerate()
  prompts[0].success({ confirm: true })
  await next()
  respond(calls[0], { ok: true })
  await next()
  assert.equal(calls[1].method, 'GET')
  respond(calls[1], { summary: 'refreshed' })
  await action
  assert.equal(tab.data.summary, 'refreshed')
  assert.equal(calls.length, 2)
})

test('device tap hands off success and rate limiting exactly once, status is never silently cached', async () => {
  research.openResearch('data-sources')
  research.openResearch('data-sources')
  await next()
  assert.equal(visits.length, 1)
  visits[0].complete()
  assert.equal(calls.length, 2)
  respond(last('/catalog'), {}, 429)
  respond(last('/oura/status'), { connected: true })
  await next()
  const tab = page('data-sources')
  tab.onLoad()
  await tab.onShow()
  assert.equal(calls.length, 2)
  assert.equal(tab.data.connected, true)
  assert.match(tab.data.catalogError, /频繁/)
  const again = tab.refresh()
  await next()
  assert.equal(calls.length, 4)
  respond(last('/catalog'), { datasets: [], connections: {} })
  respond(last('/oura/status'), { connected: false })
  await again
  assert.equal(tab.data.connected, false)
  assert.equal(tab.data.connections.length, 2)
  assert.equal(tab.data.catalogError, '')
})

test('quality page receives only a light view, shows the days first, fetches fresh on pull and renders definitions on demand', async () => {
  research.openResearch('data-quality')
  visits[0].complete()
  const tab = page('data-quality')
  tab.onLoad()
  const pending = tab.onShow()
  await next()
  assert.equal(calls.length, 2)
  assert.equal(last('/days').data.quality_only, true)
  assert.equal(last('/catalog').data.view, 'quality')
  const daily = { days: [{ day: getResearchClock().day, materialized: true }] }
  respond(last('/days'), daily)
  await next()
  assert.equal(tab.data.daysLoading, false)
  assert.equal(tab.data.loading, true)
  const catalog = { datasets: [{ name: 'meals' }], connections: {}, metrics: { 'activity.steps': { unit: 'steps' } } }
  respond(last('/catalog'), catalog)
  await pending
  assert.equal(tab.data.metricCount, 1)
  assert.equal(tab.data.metrics.length, 0)
  tab.toggleMetrics()
  assert.equal(tab.data.metrics.length, 1)
  const again = tab.onPullDownRefresh()
  await next()
  assert.equal(calls.length, 4)
  assert.equal(last('/catalog').data.fresh, true)
  respond(last('/days'), daily)
  respond(last('/catalog'), catalog)
  await again
  tab.onUnload()
})


test('meal tap starts one read, completed details can reopen but pending recipes and invalidated data cannot', async () => {
  const tab = page('nutrition')
  tab._loginAt = 101
  tab.data.meals = [{ id: 'first' }]
  tab.openMealDetail('first')
  tab.openMealDetail('first')
  await next()
  assert.equal(calls.length, 1)
  assert.equal(visits.length, 1)
  const meal = { id: 'first', analysis_status: 'completed', recommendation_status: 'completed', recipes_status: 'completed' }
  const detail = page('nutrition-detail')
  detail.applyMealData = data => { detail.data.meal = data }
  detail.onLoad({ mealId: 'first' })
  visits[0].complete()
  respond(calls[0], meal)
  await detail._detailPromise
  assert.equal(detail.data.meal, meal)
  assert.equal(await api.openMealRead('first'), meal)
  assert.equal(calls.length, 1)
  api.clearCache('/api/v1/nutrition')
  const pending = api.openMealRead('first')
  await next()
  respond(calls[1], { ...meal, recipes_status: 'pending' })
  await pending
  const retry = api.openMealRead('first')
  await next()
  assert.equal(calls.length, 3)
  respond(calls[2], meal)
  await retry
})

test('a successful bundled meal read skips the duplicate daily request even with a visible snapshot', async () => {
  routes.start()
  const tab = page('nutrition')
  const day = formatLocalDate()
  const cards = ['a','b','c'].map(id => ({ id, meal_type: 'breakfast' }))
  cache.writeSnapshot('nutrition:recent', { loginAt: 101, cards })
  const pending = tab.initPage()
  await next()
  assert.equal(tab.data.showingRecent, true)
  assert.equal(calls.length, 1)
  respond(calls[0], {
    page: 1, page_size: 10, total: 3, recorded_days: 1, summary_date: day, summary: null, meals: cards
  })
  await pending
  assert.equal(calls.length, 1)
  assert.equal(tab.data.summaryReady, true)
  assert.equal(tab.data.showingRecent, false)
  tab.onUnload()
})

test('camera open suspends recognition polling and a cancellation resumes it without uploads', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const tab = page('nutrition')
  tab._loginAt = 101
  tab._mealListRevision = 3
  tab.data.meals = [{ id: 'demo', analysis_status: 'processing' }]
  let camera, opened = 0
  wx.chooseMedia = opts => { opened++; camera = opts }
  routes.succeeded(routes.current(), { 'x-health-route': 'direct' })
  tab.watchProcessingMeal(3)
  tab.takePhoto()
  tab.takePhoto()
  t.mock.timers.tick(8100)
  await next()
  assert.equal(opened, 1)
  assert.equal(calls.length, 0)
  camera.fail({ errMsg: 'chooseMedia:fail user cancel' })
  assert.equal(tab.data.submittingPhoto, false)
  t.mock.timers.tick(4100)
  await next()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'GET')
  tab.onUnload()
  respond(calls[0], { analysis_status: 'processing' })
  delete wx.chooseMedia
})

test('editing goals only sends content on save and a slow older profile cannot overwrite the result', async () => {
  const tab = page('settings')
  tab._profile = { health_goal: 'initial', training_plan: 'plan' }
  tab._hasLoadedOnce = true
  tab.data.loading = false
  const load = tab.loadData()
  await next()
  tab.startGoalEdit()
  const count = tab.patches.length
  for (let i=1; i<=500; i++) tab.onGoalInput({ detail: { value: '甲'.repeat(i) } })
  for (let i=1; i<=1000; i++) tab.onPlanInput({ detail: { value: '乙'.repeat(i) } })
  assert.equal(tab.patches.length, count)
  const save = tab.saveGoalSettings()
  await next()
  const write = last('/profile')
  assert.equal(write.method, 'PUT')
  assert.equal(write.data.training_plan.length, 1000)
  assert.equal(write.data.health_goal.length, 500)
  respond(write, { ...write.data, user_id: 'hidden', nutrition_targets: { test: true } })
  await save
  respond(calls.find(r => r.url.endsWith('/profile') && r.method === 'GET'), { health_goal: 'initial' })
  respond(last('/polar/status'), { connected: false })
  await load
  assert.equal(tab.data.polarAuth, null)
  assert.equal(tab.data.polarUnavailable, false)
  assert.equal(tab.data.userInfo, undefined)
  assert.equal(tab._profile.health_goal.length, 500)
  assert.equal(tab.data.goalSections[1].rows[0].parts[0].text.length, 1000)
  assert.deepEqual(app.globalData.nutritionTargets, { test: true })
})

test('failed refresh cannot show success or misreport a device failure as a disconnection', async () => {
  const tab = page('settings')
  const load = tab.refreshAllData()
  await next()
  respond(last('/polar/status'), { connected: false, message: '检查失败' })
  respond(last('/profile'), {}, 500)
  await load
  assert.equal(tab.data.polarUnavailable, true)
  assert.equal(notices.includes('刷新成功'), false)
  assert.equal(notices.at(-1), '刷新失败')
})


test('journal appends only incoming rows, retains the same cached list, and saves the last note without per-character patches', async () => {
  const tab = page('health-journal')
  tab.onLoad()
  const record = id => ({ id, data: { kind: 'symptom', label: 'fixture', occurred_at: '2025-01-02T08:00:00+08:00' } })
  const first = tab.loadRecords()
  await next()
  respond(last('/records/journal'), { records: [record('one')], next_offset: 50 })
  await first
  const more = tab.loadMore()
  await next()
  respond(last('/records/journal'), { records: [record('two')], next_offset: null })
  await more
  assert.ok(tab.patches.at(-1)['records[1]'])
  assert.equal(tab.patches.at(-1).records, undefined)
  await tab.loadRecords()
  assert.equal(tab.data.records.length, 2)
  assert.equal(calls.length, 2)
  const before = tab.patches.length
  for (let i = 1; i <= 2000; i++) {
    tab.input({ currentTarget: { dataset: { field: 'notes' } }, detail: { value: '内'.repeat(i) } })
  }
  assert.equal(tab.patches.length, before)
  tab.data.value = '65'
  const save = tab.save()
  await next()
  const request = last('/research/journal')
  assert.equal(request.data.notes.length, 2000)
  tab.onHide()
  respond(request, { day: tab.data.day })
  await save
  assert.equal(tab.data.notes, '')
  assert.equal(tab._notes, undefined)
  tab.onUnload()
})

test('changing the range prevents delayed journal responses from populating the wrong dates', async () => {
  const tab = page('health-journal')
  tab.onLoad()
  const loading = tab.loadRecords()
  await next()
  await tab.selectRange('start', shiftResearchDay(tab.data.end, 1))
  respond(calls[0], { records: [{ id: 'late', data: {} }], next_offset: 50 })
  await loading
  assert.equal(tab.data.records.length, 0)
  assert.equal(tab.data.nextOffset, null)
  assert.match(tab.data.listError, /有效日期/)
  tab.onUnload()
})

test('radar batches redraws, ignores hidden work and resets pixels without accumulating scale', () => {
  let component, scales = 0, clears = 0
  const events = []
  global.Component = definition => { component = definition }
  const file = require.resolve('../components/radar-chart/radar-chart.js')
  delete require.cache[file]
  require(file)
  const ctx = new Proxy({
    scale: () => { scales++ }, clearRect: () => { clears++ }
  }, { get: (target, key) => target[key] || (() => {}) })
  const canvas = { getContext: () => ctx }
  const tab = { ...component.methods, data: { items: [20, 50, 30].map(value => ({ value })) } }
  wx.nextTick = cb => events.push(cb)
  wx.createSelectorQuery = () => ({
    in() { return this }, select() { return this }, fields() { return this },
    exec(done) { done([{ node: canvas, width: 230, height: 290 }]) }
  })
  component.lifetimes.ready.call(tab)
  for (let i = 0; i < 100; i++) tab.scheduleDraw()
  assert.equal(events.length, 1)
  events.shift()()
  tab.scheduleDraw()
  component.pageLifetimes.hide.call(tab)
  events.shift()()
  assert.equal(clears, 1)
  component.pageLifetimes.show.call(tab)
  events.shift()()
  assert.equal(clears, 2)
  assert.equal(scales, 1)
  tab.data.items = []
  tab.scheduleDraw()
  events.shift()()
  assert.equal(clears, 3)
  tab.scheduleDraw()
  component.lifetimes.detached.call(tab)
  events.shift()()
  assert.equal(clears, 3)
  assert.equal(tab._surface, null)
  delete wx.nextTick
  delete wx.createSelectorQuery
  delete global.Component
})


function processingMeal() {
  const detail = page('nutrition-detail')
  detail._isVisible = true
  detail._recommendationPollStartedAt = Date.now()
  Object.assign(detail.data, {
    mealId: 'demo', analysisStatus: 'completed', recipesStatus: 'processing', recommendationStatus: 'completed'
  })
  return detail
}

const finished = {
  id: 'demo', meal_type: 'lunch', analysis_status: 'completed',
  recommendation_status: 'completed', recipes_status: 'completed'
}

test('recipe completion returns a matching meal in the same request', async () => {
  const detail = processingMeal()
  const poll = detail.pollRecommendationStatus()
  await next()
  assert.deepEqual(calls[0].data, { watch_recipes: true, seen_recommendation: true, wait_ms: 3500 })
  respond(calls[0], { ...finished, meal_id: 'demo', meal: finished, waited_ms: 900 })
  await poll
  assert.equal(detail.data.recipesStatus, 'completed')
  assert.equal(detail.data.meal.id, 'demo')
  assert.equal(calls.length, 1)
  assert.equal(detail._recommendationPollTimer, null)
  detail.onUnload()
})

test('a response from before leaving the page is ignored even after returning', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const detail = processingMeal()
  const poll = detail.pollRecommendationStatus()
  await next()
  detail.onHide()
  detail.onShow()
  respond(calls[0], { ...finished, meal_id: 'demo', meal: finished })
  await poll
  assert.equal(detail.data.recipesStatus, 'processing')
  t.mock.timers.tick(501)
  await next()
  assert.equal(calls.length, 2)
  detail.onHide()
  respond(calls[1], { ...finished, meal_id: 'demo', meal: finished })
  await next()
  assert.equal(detail.data.recipesStatus, 'processing')
  t.mock.timers.tick(10000)
  assert.equal(calls.length, 2)
  detail.onUnload()
})

test('a new summary is rendered before recipes and an unrelated embedded meal falls back to detail', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const detail = processingMeal()
  detail.data.recommendationStatus = 'pending'
  const poll = detail.pollRecommendationStatus()
  await next()
  assert.equal(calls[0].data.seen_recommendation, false)
  const partial = { ...finished, recipes_status: 'processing' }
  respond(calls[0], { ...partial, meal_id: 'demo', meal: partial })
  await poll
  assert.equal(detail.data.recommendationStatus, 'completed')
  assert.equal(detail.data.recipesStatus, 'processing')
  assert.equal(calls.length, 1)
  const follow = detail.pollRecommendationStatus()
  await next()
  respond(calls[1], { ...finished, meal_id: 'demo', meal: { ...finished, id: 'other' } })
  await next()
  assert.match(calls[2].url, /\/meals\/demo$/)
  respond(calls[2], finished)
  await follow
  assert.equal(detail.data.meal.id, 'demo')
  assert.equal(detail.data.recipesStatus, 'completed')
  detail.onUnload()
})

test('preview preserves matching portions, optional macros and compatibility with older servers', async () => {
  const detail = processingMeal()
  detail.data.analysisStatus = 'processing'
  const poll = detail.pollCoreStatus()
  await next()
  const preview = { foods: ['甲', '', '乙', '丙'], weights_g: [61.6, 45, null, 5], total_calories: 12,
    total_protein: 0, total_carbs: 1.88, total_fat: 0 }
  respond(calls[0], { analysis_status: 'processing', preview })
  await poll
  assert.deepEqual(detail.data.preview, {
    foods: '甲 62 g、乙、丙 5 g', calories: '12', protein: '0', carbs: '1.9', fat: '0'
  })
  const again = detail.pollCoreStatus()
  await next()
  assert.equal(calls[1].data.seen_preview, true)
  respond(calls[1], { analysis_status: 'processing', preview: { foods: ['乙'] } })
  await again
  assert.deepEqual(detail.data.preview, { foods: '乙', calories: '—', protein: '—' })
  detail.onUnload()
})

test('a write invalidates an in-flight Today read and only the newer response can mark it fresh', async () => {
  const tab = page('index')
  tab.setDates()
  const first = tab.loadData({ silent: true })
  await next()
  api.clearCache('/api/v1/nutrition')
  const second = tab.loadData({ silent: true })
  await next()
  assert.equal(calls.length, 2)
  respond(calls[1], { dashboard: {}, readiness: { score: 84 } })
  await second
  const fresh = storage.get('lastRefreshTime')
  respond(calls[0], { dashboard: {}, readiness: { score: 42 } })
  await first
  assert.equal(tab.data.readinessData.score, 84)
  assert.equal(cache.readSnapshot('index:today', 30000, 101).readinessData.score, 84)
  assert.equal(storage.get('lastRefreshTime'), fresh)
  assert.equal(calls.length, 2)
})

test('returning to AI after clearing the cache refreshes it, with no work in a hidden tab', async () => {
  const tab = page('ai')
  tab.onLoad()
  tab.onShow()
  await next()
  respond(calls[0], { summary: 'first' })
  await tab._loadPromise
  const refresh = tab.loadData()
  await next()
  tab.onHide()
  api.clearAllCache()
  respond(calls[1], { summary: 'expired' })
  await refresh
  assert.equal(tab.data.summary, 'first')
  assert.equal(calls.length, 2)
  assert.equal(cache.readSnapshot('ai:today'), null)
  tab.onShow()
  await next()
  assert.equal(calls.length, 3)
  respond(calls[2], { summary: 'current' })
  await tab._loadPromise
  assert.equal(tab.data.summary, 'current')
  tab.onUnload()
})

test('retained tabs reset after reauthentication without losing a draft on ordinary navigation', async () => {
  const tab = page('settings')
  tab.onLoad()
  tab.onShow()
  await next()
  respond(last('/user/profile'), { health_goal: 'first', training_plan: 'plan' })
  await tab._loadPromise
  tab.startGoalEdit()
  tab.onGoalInput({ detail: { value: 'draft' } })
  tab.onHide()
  tab.onShow()
  assert.equal(tab._goalDraft, 'draft')
  assert.equal(calls.length, 2)
  tab.onHide()
  login(202)
  tab.onShow()
  assert.equal(tab._goalDraft, '')
  assert.equal(tab._profile, null)
  assert.equal(tab.data.editingGoal, false)
  assert.deepEqual(tab.data.goalSections, [])
  assert.equal(tab.data.hasContent, false)
  await next()
  assert.equal(calls.length, 4)
  respond(calls[0], { connected: true })
  respond(last('/polar/status'), { connected: false })
  respond(last('/user/profile'), { health_goal: 'next' })
  await tab._loadPromise
  assert.equal(tab._profile.health_goal, 'next')
  assert.equal(tab.data.polarAuth, null)
  tab.onUnload()
})

test('opening Today from a cold app consumes two shared reads without duplicate meal prefetch', async () => {
  let instance
  global.App = def => { instance = def }
  global.getCurrentPages = () => []
  try {
    delete require.cache[require.resolve('../app.js')]
    require('../app.js')
    instance.applyAuthSession({ loginAt: 101, accessToken: 'demo-101' })
    instance._launchPath = 'pages/index/index'
    instance.notifyLoginSuccess()
    const home = page('index')
    home.onLoad()
    home.onShow()
    await next()
    assert.equal(calls.length, 2)
    const nutrition = page('nutrition')
    const read = nutrition.initPage()
    await next()
    respond(last('/dashboard/today-bundle'), { dashboard: {}, research_today: { days: [] } })
    respond(last('/nutrition/meals'), { page: 1, page_size: 10, total: 0, meals: [],
      summary: null, summary_date: formatLocalDate(), recorded_days: 0 })
    await Promise.all([home._loadPromise, read])
    assert.equal(calls.length, 2)
    assert.equal(nutrition.data.summaryReady, true)
    home.onUnload()
    nutrition.onUnload()
  } finally {
    delete global.App
    delete global.getCurrentPages
  }
})

test('while waiting in the meal list one short read shows a preview, then refreshes just once on completion', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const tab = page('nutrition')
  tab._loginAt = 101
  tab._mealListRevision = 5
  tab.data.meals = [{ id: 'demo', analysis_status: 'processing' }]
  let updates = 0
  tab.loadData = () => { updates++ }
  tab.watchProcessingMeal(5)
  t.mock.timers.tick(500)
  await next()
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].data, { wait_ms: 4000 })
  respond(calls[0], { meal_id: 'demo', analysis_status: 'processing', waited_ms: 215,
    preview: { total_calories: 510.6 } })
  await next()
  assert.equal(tab.data.meals[0].preview_kcal, 511)
  t.mock.timers.tick(200)
  await next()
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].data, { wait_ms: 4000, seen_preview: true })
  t.mock.timers.tick(3400)
  await next()
  assert.equal(calls.length, 2)
  respond(calls[1], { analysis_status: 'completed', meal_id: 'demo', waited_ms: 3200 })
  await next()
  t.mock.timers.tick(9000)
  assert.equal(calls.length, 2)
  assert.equal(updates, 1)
  tab.onUnload()
})

test('a hidden or superseded meal list ignores a late result and an older server falls back to bounded reads', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const tab = page('nutrition')
  tab._loginAt = 101
  tab._mealListRevision = 5
  tab.data.meals = [{ id: 'demo', analysis_status: 'processing' }]
  tab.loadData = () => assert.fail('crossed views')
  tab.watchProcessingMeal(5)
  t.mock.timers.tick(500)
  await next()
  tab.onHide()
  tab._visible = true
  tab.watchProcessingMeal(5)
  respond(calls[0], { analysis_status: 'completed' })
  await next()
  t.mock.timers.tick(500)
  await next()
  respond(calls[1], { analysis_status: 'processing' })
  await next()
  t.mock.timers.tick(3999)
  await next()
  assert.equal(calls.length, 2)
  t.mock.timers.tick(1)
  await next()
  assert.equal(calls.length, 3)
  tab.onUnload()
  respond(calls[2], { analysis_status: 'completed' })
  await next()
})

test('quality details are expanded locally and disappear if a subsequent response removed the row', async () => {
  const tab = page('data-quality')
  tab.onLoad()
  tab._visible = true
  const first = tab.loadCatalog()
  await next()
  respond(last('/catalog'), { datasets: [{ name: 'training_weekly', source: 'training_service',
    description: 'fixture', records: 0, recorded_days: 0 }] })
  await first
  assert.equal(tab.data.datasets[0].name, '训练周汇总')
  assert.equal(tab.data.datasets[0].recordedDays, '0')
  assert.equal(tab.data.datasets[0].description, undefined)
  tab.toggleDataset({currentTarget: { dataset: { key: 'training_weekly' } }})
  assert.equal(tab.data.selectedDataset.description, 'fixture')
  assert.equal(calls.length, 1)
  const refresh = tab.loadCatalog()
  await next()
  respond(last('/catalog'), { datasets: [] })
  await refresh
  assert.equal(tab.data.selectedDataset, null)
  tab.onUnload()
})

test('settings shares device records, checks live status near the card and disconnects off screen', async () => {
  const observers = []
  wx.createIntersectionObserver = () => {
    const o = {
      relativeToViewport() { return this },
      observe(selector, callback) { this.notify = callback; this.selector = selector },
      disconnect() { this.stopped = true }
    }
    observers.push(o)
    return o
  }
  const tab = page('settings')
  try {
    tab.onLoad()
    tab.onShow()
    await next()
    assert.equal(last('/polar/status'), undefined)
    assert.equal(last('/catalog'), undefined)
    respond(last('/profile'), { health_goal: 'initial' })
    await tab._loadPromise
    await next()
    assert.equal(tab.data.hasContent, true)
    assert.equal(last('/catalog').data.view, 'sources')
    respond(last('/catalog'), { datasets: [], connections: { polar: { active: true, last_sync_at: '2026-12-01T13:59:10+08:00' } } })
    await next()
    assert.equal(tab.data.polarRecord.active, true)
    assert.match(tab.data.polarRecord.lastSync, /^2026-12-0[12] \d\d:\d\d$/)
    assert.equal(tab.data.polarAuth, null)
    assert.equal(tab.data.polarDeferred, true)
    assert.equal(observers.length, 1)
    assert.equal(observers[0].selector, '#polar-card')
    tab.onHide()
    observers[0].notify({ intersectionRatio: 1 })
    assert.ok(observers[0].stopped)
    await next()
    assert.equal(calls.length, 2)
    tab.onShow()
    observers[1].notify({ intersectionRatio: .5 })
    observers[1].notify({ intersectionRatio: 1 })
    await next()
    assert.equal(calls.length, 3)
    respond(last('/polar/status'), { connected: false, message: '检查失败' })
    await next()
    assert.equal(tab.data.polarUnavailable, true)
    assert.equal(tab.data.polarDeferred, false)
    const force = tab.checkPolar()
    await next()
    respond(last('/polar/status'), { connected: true })
    await force
    assert.ok(tab.data.polarAuth)
    assert.equal(tab.data.polarUnavailable, false)
    await research.getResearchCatalog('sources')
    assert.equal(calls.length, 4)
  } finally {
    tab.onUnload()
    delete wx.createIntersectionObserver
  }
})

test('leaving settings during a profile read defers the saved device request until return', async () => {
  wx.createIntersectionObserver = () => ({ relativeToViewport() { return this }, observe() {}, disconnect() {} })
  const tab = page('settings')
  try {
    tab.onLoad()
    tab.onShow()
    await next()
    tab.onHide()
    respond(last('/profile'), { health_goal: 'on screen first' })
    await tab._loadPromise
    await next()
    assert.equal(calls.length, 1)
    tab.onShow()
    await next()
    assert.equal(calls.length, 2)
    respond(last('/catalog'), { datasets: [], connections: { polar: { active: false } } })
    await next()
    assert.equal(tab.data.polarRecord.active, false)
    assert.equal(last('/polar/status'), undefined)
  } finally {
    tab.onUnload()
    delete wx.createIntersectionObserver
  }
})

test('a second invalidation cannot trap a cold view in its loading state or retry forever', async () => {
  const tab = page('index')
  tab.setDates()
  const pending = tab.loadData({ silent: true })
  await next()
  for (const score of [37, 39]) {
    api.clearCache('/api/v1/nutrition')
    respond(last('/today-bundle'), { dashboard: {}, readiness: { score } })
    await next()
  }
  await pending
  assert.equal(calls.length, 2)
  assert.equal(tab.data.loading, false)
  assert.equal(tab.data.healthLoading, false)
  assert.ok(tab.data.loadError)
  assert.equal(cache.readSnapshot('index:today'), null)
  const retry = tab.loadData()
  await next()
  respond(last('/today-bundle'), { dashboard: {}, readiness: { score: 93 } })
  await retry
  assert.equal(tab.data.readinessData.score, 93)
  assert.equal(tab.data.loadError, '')
})

test('sources recovers a catalog delivered while hidden without duplicating a slow live check', async () => {
  const tab = page('data-sources')
  tab.onLoad()
  const initial = tab.onShow()
  await next()
  tab.onHide()
  respond(last('/catalog'), { datasets: [], connections: { oura: { active: true } } })
  await next()
  const back = tab.onShow()
  await next()
  assert.equal(calls.length, 2)
  assert.equal(tab.data.connections.length, 2)
  assert.equal(tab.data.loading, false)
  assert.equal(tab.data.checking, true)
  respond(last('/oura/status'), { connected: true })
  await Promise.all([initial, back])
  assert.equal(tab.data.connected, true)
  assert.equal(tab.data.checking, false)
  tab.onUnload()
})

test('a device sync that ends off screen restores its result without hidden follow-up reads', async () => {
  const tab = page('data-sources')
  tab.onLoad()
  tab._visible = true
  const sync = tab.syncRecent()
  await next()
  assert.equal(calls[0].method, 'POST')
  tab.onHide()
  respond(calls[0], {})
  await sync
  await next()
  assert.equal(calls.length, 1)
  const back = tab.onShow()
  await next()
  assert.equal(tab.data.syncing, false)
  assert.match(tab.data.syncMessage, /同步已完成/)
  assert.equal(calls.length, 3)
  respond(last('/catalog'), { datasets: [], connections: {} })
  respond(last('/oura/status'), { connected: true })
  await back
  tab.onUnload()
})
