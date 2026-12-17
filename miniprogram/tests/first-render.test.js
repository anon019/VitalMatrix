const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { formatLocalDate } = require('../utils/date.js')
const storage = new Map()
let requests, observer, reads
const app = { globalData: { isLoggedIn: true }, whenAuthenticated: async () => ({ loginAt: 123 }) }
global.getApp = () => app
global.wx = {
  getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
  getStorageSync(key) {
    if (key === 'authSessionV2') reads++
    return storage.get(key)
  },
  setStorageSync: (key, value) => storage.set(key, value),
  getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
  removeStorageSync: key => storage.delete(key),
  request: options => requests.push(options),
  showToast() {},
  createIntersectionObserver() {
    observer = {
      relativeToViewport() { return this },
      observe(selector, callback) { this.notify = callback },
      disconnect() { this.stopped = true }
    }
    return observer
  }
}

const api = require('../utils/request.js')
const cache = require('../utils/swr-cache.js')
const tick = () => new Promise(resolve => setImmediate(resolve))
const reply = (call, data, statusCode = 200) => call.success({ statusCode, data })

function createPage(name) {
  let definition
  global.Page = value => { definition = value }
  const id = require.resolve(`../pages/${name}/${name}.js`)
  delete require.cache[id]
  require(id)
  return {
    ...definition, data: structuredClone(definition.data), _isActive: true, patches: [],
    setData(patch, callback) {
      this.patches.push(patch)
      for (const [key, value] of Object.entries(patch)) {
        const image = key.match(/^meals\[(\d+)\]\.(thumbnail_path|image_unavailable)$/)
        if (image) this.data.meals[Number(image[1])][image[2]] = value
        else this.data[key] = value
      }
      callback?.()
    }
  }
}

beforeEach(() => {
  requests = []
  reads = 0
  api.clearAllCache()
  storage.clear()
  storage.set('authSessionV2', {
    access_token: 'fixture', auth_mode: 'fixed_miniprogram', login_at: 123, expires_at: Date.now() + 86400000
  })
})

test('one storage read per authenticated GET, no extra business calls on gateway failure', async () => {
  const page = createPage('index')
  page.setDates()
  const load = page.loadData({ silent: true })
  await tick()
  assert.equal(reads, 1)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].header.Authorization, 'Bearer fixture')
  reply(requests[0], { dashboard: {}, readiness: { score: 80 }, research_today: { days: [] } })
  await load
  assert.equal(page.data.readinessData.score, 80)
  const firstRefresh = storage.get('lastRefreshTime')
  for (const status of [502, 429, 200]) {
    const next = page.retryLoad()
    await tick()
    reply(requests.at(-1), {}, status)
    await next
    assert.equal(page.data.readinessData.score, 80)
    assert.match(page.data.loadError, /保留/)
    assert.equal(storage.get('lastRefreshTime'), firstRefresh)
    assert.equal(page.data.loading, false)
  }
  assert.equal(requests.length, 4)
  assert.equal(api.legacyFallback({ code: 404 }), null)
  assert.throws(() => api.legacyFallback({ code: 'TIMEOUT' }))
})

test('latest selection wins when 7, 14 and 30 day requests resolve in reverse order', async () => {
  const page = createPage('trends')
  const pending = [page.loadData(), page.switchRange(14), page.switchRange(30)]
  await tick()
  assert.deepEqual(requests.map(call => call.data.days), [7, 14, 30])
  for (const call of requests.slice().reverse()) {
    reply(call, { overview: {}, activity: { records: [{ day: formatLocalDate(), steps: 1200 }] },
      nutrition_expected_days: call.data.days, nutrition_recorded_days: call.data.days - 1 })
  }
  await Promise.all(pending)
  assert.equal(page.data.selectedDays, 30)
  assert.equal(page.data.nutritionRecordedDays, 29)
  assert.equal(cache.readSnapshot('trends:7'), null)
  assert.equal(cache.readSnapshot('trends:14'), null)
  assert.equal(cache.readSnapshot('trends:30').stepsData.length, 30)
  assert.equal(page.data.stepsData.length, 0)
  observer.notify({ id: 'trend-activity', intersectionRatio: 0.01 })
  assert.equal(page.data.stepsData.length, 30)
  assert.equal(page.data.stepsData.at(-1).value, 1200)
  assert.deepEqual(page.data.activityScoreData, [])
  assert.equal(page.data.missing.training, true)
  assert.equal(page.data.missing.activity, undefined)
  page.onUnload()
  assert.ok(observer.stopped)
  observer.notify({ id: 'trend-sleep', intersectionRatio: 0.1 })
  assert.equal(page.data.hrvData.length, 0)
})

test('30-day transfer budget, identical refresh and lazy chart fallback', () => {
  const page = createPage('trends')
  page.data.selectedDays = 30
  const dates = page.getLast7Days()
  const points = dates.map((date, i) => ({
    date, score: 70 + i, baseScore: 66 + i, napScoreBoost: 3, napHours: 1, napDeepMin: 5,
    napRemMin: 6, mainSleepHours: 6, mainDeepMin: 50, mainRemMin: 60, napBoost: 3,
    hrv: 40, rhr: 55, breath: 15, steps: 9000, sedentary_min: 50, spo2: 98, stressed_min: 30,
    restored_min: 20, hr_position: 33, zone2_min: 21, hi_min: 3, fat_burn: 20, calories: 370
  }))
  const series = ['sleep', 'sleepDetail', 'readiness', 'activity', 'stress', 'spo2', 'training', 'heartrate']
  const data = Object.fromEntries(series.map(key => [key, points]))
  const nutrition = Object.fromEntries(['calories', 'protein_g', 'carbs_g', 'fat_g', 'meals_count']
    .map((key, i) => [key, dates.map(() => [1850, 100, 200, 52, 3][i])]))
  const render = () => page.processAndSetData(data, {
    nutritionTrendCards: page.buildNutritionTrendCards(nutrition), nutritionRecordedDays: 30, nutritionExpectedDays: 30
  })
  render()
  assert.ok(Buffer.byteLength(JSON.stringify(page.patches[0])) < 6500)
  assert.equal(page.data.nutritionTrendCards[0].values.length, 30)
  assert.match(page.data.nutritionTrendCards[0].ariaLabel, /30日/)
  render()
  assert.equal(page.patches.length, 1)
  page.disconnectCharts()
  const original = wx.createIntersectionObserver
  try {
    wx.createIntersectionObserver = undefined
    render()
    assert.equal(page.data.hrPositionData.length, 30)
    assert.equal(page.data.stepsData[0].value, 9000)
    assert.equal(page.data.restoredData.length, 30)
  } finally {
    wx.createIntersectionObserver = original
  }
})

test('no yesterday snapshot under today labels, scoped invalidation cancels delayed writes', async () => {
  storage.set(cache.SNAPSHOT_PREFIX + 'index:today', { day: '2000-01-01', timestamp: Date.now(), data: {} })
  assert.equal(cache.readSnapshot('index:today'), null)
  for (const key of ['index:today', 'ai:today', 'trends:30']) cache.writeSnapshot(key, { ok: true })
  api.clearCache('/api/v1/nutrition/meals/example')
  assert.ok(cache.readSnapshot('index:today'))
  api.clearCache('/api/v1/nutrition')
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(cache.readSnapshot('index:today'), null)
  assert.equal(cache.readSnapshot('trends:30'), null)
  assert.ok(cache.readSnapshot('ai:today'))
})

test('unknown sleep is not zero, explicit zero is preserved', () => {
  const page = createPage('index')
  const readiness = { score: 82 }
  assert.equal(page.computeMorningCheckData(null, readiness).morningAlert, null)
  assert.equal(page.processReadinessData({ records: [] }), null)
  const sleep = deep => page.processSleepData({ records: [{ day: formatLocalDate(),
    segments: [{ sleep_type: 'long_sleep', deep_sleep_minutes: deep }] }] })
  assert.equal(sleep(null).deep_min, null)
  assert.equal(page.computeMorningCheckData(sleep(null), readiness).deepAlert, false)
  assert.equal(page.computeMorningCheckData(sleep(0), readiness).deepAlert, true)
})

test('photo entry and meals render before weekly data, summary drops unused payloads', async () => {
  const page = createPage('nutrition')
  const load = page.loadData()
  await tick()
  assert.equal(page.data.ready, true)
  assert.equal(requests.length, 2)
  reply(requests.find(r => r.url.endsWith('/meals')), { meals: [{ id: 1, total_protein: 0 }], total: 1 })
  reply(requests.find(r => r.url.includes('/daily/')), { meals_count: 1, extra: 'ignore' })
  await tick()
  assert.equal(page.data.mealsReady, true)
  assert.equal(page.data.meals[0].total_protein, '0.0')
  assert.equal(page.data.meals[0].total_fat, '—')
  assert.equal(page.data.coverageReady, false)
  assert.equal(page.data.todaySummary.extra, undefined)
  assert.equal(requests.length, 3)
  reply(requests.find(r => r.url.endsWith('/weekly')), { recorded_days: 2 })
  await load
  assert.equal(page.data.recordedDays, 2)
})

test('profile renders while Polar is pending, preserving edits on refresh', async () => {
  const page = createPage('settings')
  page.data.editingGoal = true
  page.data.goalDraft = 'unsaved'
  const load = page.loadData()
  await tick()
  reply(requests.find(r => r.url.endsWith('/profile')), { health_goal: 'saved' })
  await load
  assert.equal(page.data.loading, false)
  assert.equal(page.data.polarLoading, true)
  assert.equal(page.data.goalDraft, 'unsaved')
  reply(requests.find(r => r.url.endsWith('/status')), {}, 503)
  await tick()
  assert.equal(page.data.polarUnavailable, true)
})

test('legacy heart-rate fallback is capped, while service errors stop at the batch endpoint', async () => {
  const failed = api.getOuraHeartrateDetails(30)
  await tick()
  reply(requests[0], {}, 503)
  await assert.rejects(failed, error => error.code === 503)
  assert.equal(requests.length, 1)
  const legacy = api.getOuraHeartrateDetails(14)
  await tick()
  reply(requests[1], {}, 404)
  let completed = 2
  for (let i = 0; i < 14; i++) {
    await tick()
    assert.ok(requests.length - completed <= 3)
    reply(requests[completed++], { lowest_hr: 55 })
  }
  const records = await legacy
  assert.equal(new Set(records.map(row => row.day)).size, 14)
})

test('cold Today starts one meal read without waiting for dashboard, hidden Today skips it', async () => {
  for (const hidden of [false, true]) {
    requests = []
    api.clearAllCache()
    storage.delete('lastRefreshTime')
    const page = createPage('index')
    page.onLoad()
    page.onShow()
    if (hidden) page.onHide()
    await tick()
    assert.ok(requests[0].url.endsWith('/dashboard/today-bundle'))
    assert.equal(requests.length, hidden ? 1 : 2)
    assert.ok(requests.every(r => r.enableHttp2 && r.method === 'GET'))
    if (!hidden) {
      assert.ok(requests[1].url.endsWith('/nutrition/meals'))
      assert.equal(requests[1].data.card_images, true)
      assert.equal(requests[1].data.preview_limit, 3)
      assert.equal(requests[1].timeout, 4000)
      reply(requests[1], { meals: [], total: 0 })
    }
    reply(requests[0], {}, 502)
    await tick()
    assert.equal(requests.length, hidden ? 1 : 2)
    page.onUnload()
  }
})

test('cached health view waits for authentication and remains hidden when it fails', async () => {
  const page = createPage('index')
  cache.writeSnapshot('index:today', { healthSummary: 'private fixture' })
  const original = app.whenAuthenticated
  try {
    app.whenAuthenticated = async () => { throw new Error('login failed') }
    page.onLoad()
    await tick()
    assert.equal(page.data.authError, 'login failed')
    assert.equal(page.data.healthSummary, '')
    assert.equal(requests.length, 0)
  } finally {
    app.whenAuthenticated = original
  }
})

test('metric selection keeps all averages and switches locally without new chart computations', async () => {
  const page = createPage('trends')
  let builds = 0
  const original = page.buildNutritionTrendCards
  page.buildNutritionTrendCards = function (...args) {
    builds++
    return original.apply(this, args)
  }
  const load = page.switchRange(30)
  await tick()
  const nutrition = Object.fromEntries(['calories', 'protein_g', 'carbs_g', 'fat_g', 'meals_count']
    .map((key, i) => [key, Array(30).fill([1800, 86, 215, 66, 3][i])]))
  reply(requests[0], { overview: { nutrition } })
  await load
  assert.equal(page.data.nutritionOptions.length, 5)
  assert.equal(page.data.nutritionTrendCards.length, 1)
  assert.equal(page.data.nutritionTrendCards[0].field, 'calories')
  const select = field => page.selectNutritionMetric({ currentTarget: { dataset: { field } } })
  page.onBarTap({ currentTarget: { dataset: { metric: '热量', date: '2026-12-01', value: '--', unit: 'kcal' } } })
  assert.match(page.data.selectedBarInfo.text, /暂无记录/)
  select('protein_g')
  assert.equal(page.data.selectedBarInfo, null)
  assert.equal(page.data.nutritionTrendCards[0].average, '86.0')
  const count = page.patches.length
  select('protein_g')
  assert.equal(page.patches.length, count)
  select('all')
  assert.equal(page.data.nutritionTrendCards.length, 5)
  select('all')
  assert.equal(page.data.nutritionTrendCards[0].field, 'protein_g')
  assert.equal(cache.readSnapshot('trends:30').nutritionTrendCards.length, 5)
  await page.loadData({ silent: true })
  assert.equal(builds, 1)
  assert.equal(requests.length, 1)
  const refresh = page.retryLoad()
  await tick()
  reply(requests[1], { overview: { nutrition: { ...nutrition, protein_g: Array(30).fill(96) } } })
  await refresh
  assert.equal(builds, 2)
  assert.equal(page.data.nutritionTrendCards[0].average, '96.0')
})

test('all tabs can pull to retry authentication without revealing cached data or duplicating loads', async () => {
  let stops = 0
  wx.stopPullDownRefresh = () => stops++
  try {
    for (const name of ['index', 'trends', 'ai', 'nutrition', 'settings']) {
      const page = createPage(name)
      let attempts = 0
      let loads = 0
      let finish
      page.data.authError = '连接失败'
      page.loadData = async () => { loads++ }
      app.retryAuthentication = () => {
        attempts++
        return new Promise(resolve => { finish = resolve })
      }
      const retry = page.onPullDownRefresh()
      const second = page.retryAuthentication()
      assert.equal(page.data.authRetrying, true)
      assert.equal(page.data.authError, '连接失败')
      assert.equal(loads, 0)
      finish()
      await Promise.all([retry, second])
      assert.equal(page.data.authRetrying, false)
      assert.equal(page.data.authError, '')
      assert.equal(attempts, 1)
      assert.equal(loads, 1)
    }
    assert.equal(stops, 5)
  } finally {
    delete wx.stopPullDownRefresh
    delete app.retryAuthentication
  }
})

test('business 502 is not classified as a WeChat authentication failure', async () => {
  const response = api.request({ url: '/example' })
  await tick()
  reply(requests[0], 'Bad Gateway', 502)
  await assert.rejects(response, error => error.code === 502 && !/微信|登录|认证/.test(error.message))
  assert.ok(storage.get('authSessionV2'))
})

test('a retry reuses a session recovered elsewhere and leaves background tabs idle', async () => {
  let instance
  let foreground = 0
  let background = 0
  global.App = def => { instance = def }
  global.getCurrentPages = () => [
    { onLoginSuccess() { background++ } },
    { onLoginSuccess() { foreground++ } }
  ]
  try {
    require('../app.js')
    cache.writeSnapshot('index:today', { ok: true })
    await instance.retryAuthentication()
    assert.equal(foreground, 1)
    assert.equal(background, 0)
    assert.equal(instance.globalData.isLoggedIn, true)
    assert.equal(requests.length, 0)
    assert.ok(cache.readSnapshot('index:today'))
    instance.clearLoginState()
    assert.equal(instance.authReadyPromise, null)
  } finally {
    delete global.App
    delete global.getCurrentPages
  }
})

test('failed reconnect keeps protected content hidden and a subsequent retry succeeds', async () => {
  const page = createPage('index')
  page.data.authError = '连接失败'
  let loads = 0
  page.loadData = async () => { loads++ }
  try {
    app.retryAuthentication = async () => { throw new Error('暂时未收到响应') }
    await page.retryAuthentication()
    assert.equal(page.data.authRetrying, false)
    assert.equal(page.data.authError, '暂时未收到响应')
    assert.equal(loads, 0)
    app.retryAuthentication = async () => ({})
    await page.retryAuthentication()
    assert.equal(page.data.authError, '')
    assert.equal(loads, 1)
  } finally {
    delete app.retryAuthentication
  }
})

test('recent cards render after authentication, exclude media and analysis, and paginate before weekly', async () => {
  const page = createPage('nutrition')
  cache.writeSnapshot('nutrition:recent', { loginAt: 123, cards: [{ id: 'old' }] })
  const load = page.initPage()
  assert.equal(page.data.meals.length, 0)
  await tick()
  assert.equal(page.data.meals[0].id, 'old')
  assert.equal(page.data.showingRecent, true)
  assert.ok(requests[0].url.endsWith('/meals'))
  assert.equal(requests[0].data.compact, true)
  assert.equal(requests[0].data.preview_limit, 3)
  reply(requests[0], { meals: [{
    id: 'new', thumbnail_path: '/short-lived', ai_analysis: { ignored: 'unneeded' },
    overall_score: '86', overall_rating: '良好'
  }], total: 12 })
  await tick()
  assert.equal(page.data.showingRecent, false)
  const [card] = cache.readSnapshot('nutrition:recent').cards
  assert.equal(card.overall_score, '86')
  assert.ok(!('thumbnail_path' in card) && !('ai_analysis' in card))
  page.onReachBottom()
  await tick()
  assert.equal(requests[3].data.page, 2)
  assert.equal(requests[3].data.compact, true)
  reply(requests[3], { meals: [], total: 12 })
  reply(requests[1], {})
  reply(requests[2], {})
  await load
  api.clearCache('/api/v1/nutrition')
  assert.equal(cache.readSnapshot('nutrition:recent'), null)
})

test('small JPEG skips re-encoding and large portrait keeps its aspect ratio', () => {
  const page = createPage('nutrition')
  const uploads = []
  page.uploadImage = file => uploads.push(file)
  wx.getImageInfo = ({ success }) => success({ type: 'jpeg', width: 800, height: 1200 })
  page.compressImage('small.jpg', 420000)
  wx.getImageInfo = ({ success }) => success({ type: 'jpeg', width: 3000, height: 4000 })
  wx.compressImage = options => {
    assert.equal(options.compressedWidth, 1200)
    assert.equal(options.compressedHeight, 1600)
    options.success({ tempFilePath: 'scaled.jpg' })
  }
  page.compressImage('large.jpg', 7200000)
  assert.deepEqual(uploads, ['small.jpg', 'scaled.jpg'])
})

test('one upload opens local photo, previews then fetches a single full result without new generation', async () => {
  const page = createPage('nutrition')
  page.data.selectedMealType = 'lunch'
  let progress, uploads = 0, upload, nav
  wx.navigateTo = ({ url }) => { nav = url }
  wx.uploadFile = options => {
    uploads++
    upload = options
    return { onProgressUpdate(fn) { progress = fn } }
  }
  const pending = page.uploadImage('local.jpg')
  assert.equal(page.uploadImage('local.jpg'), pending)
  await tick()
  for (const value of [21, 22, 29, 100]) progress({ progress: value })
  assert.equal(page.patches.filter(p => p.uploadStatusText?.includes('20%')).length, 1)
  assert.match(page.data.uploadStatusText, /保存/)
  const meal = { id: 'mock', analysis_status: 'processing', meal_type: 'lunch', photo_path: '/remote.jpg' }
  reply(upload, JSON.stringify(meal), 201)
  await pending
  assert.match(nav, /mealId=mock/)
  const detail = createPage('nutrition-detail')
  detail.scheduleCorePoll = () => {}
  detail.onLoad({ mealId: 'mock' })
  detail.onShow()
  await tick()
  assert.equal(detail.data.localPhoto, 'local.jpg')
  assert.equal(detail.data.analysis, null)
  assert.equal(requests.length, 0)
  const first = detail.pollCoreStatus()
  await detail.pollCoreStatus()
  await tick()
  assert.ok(requests[0].url.endsWith('/analysis-status'))
  reply(requests[0], { analysis_status: 'processing', preview: { foods: ['米饭', '鸡蛋'], total_calories: 248 } })
  await first
  assert.deepEqual(detail.data.preview, { foods: '米饭、鸡蛋', calories: '248', protein: '—' })
  detail.onImageError()
  assert.equal(detail.data.localPhoto, '')
  assert.match(detail.data.meal.photo_path, /remote.jpg/)
  const second = detail.pollCoreStatus()
  await tick()
  reply(requests[1], { analysis_status: 'completed' })
  await tick()
  assert.ok(requests[2].url.endsWith('/meals/mock'))
  reply(requests[2], { ...meal, analysis_status: 'completed', total_calories: 251 })
  await second
  assert.equal(detail.data.analysisStatus, 'completed')
  assert.equal(detail.data.meal.total_calories, '251')
  assert.equal(detail.data.preview, null)
  assert.equal(uploads, 1)
  assert.equal(requests.length, 3)
  assert.ok(requests.every(r => r.method === 'GET'))
  detail.onUnload()
})

test('ambiguous upload timeout never replays the photo or jumps to an earlier meal', async () => {
  const page = createPage('nutrition')
  let uploads = 0, modals = 0
  wx.showModal = () => { modals++ }
  wx.navigateTo = () => assert.fail('ambiguous result')
  wx.uploadFile = ({ fail }) => { uploads++; fail({ errMsg: 'uploadFile:fail timeout' }) }
  page.data.selectedMealType = 'lunch'
  const pending = page.uploadImage('photo.jpg')
  await tick()
  assert.equal(requests[0].method, 'GET')
  const now = new Date().toISOString()
  reply(requests[0], { meals: ['one', 'two'].map(id => ({ id, meal_type: 'lunch', created_at: now })), total: 2 })
  await pending
  assert.equal(uploads, 1)
  assert.equal(modals, 1)
  assert.equal(page.data.submittingPhoto, false)
  const retry = page.recoverMealAfterUploadTimeout('lunch')
  await tick()
  reply(requests[1], { meals: [
    { id: 'old', meal_type: 'lunch', created_at: new Date(Date.now() - 60000).toISOString() },
    { id: 'minute', meal_type: 'lunch', meal_time: now }
  ] })
  assert.equal(await retry, null)
})

test('an uncertain edge response checks only card metadata once and never replays the upload', async () => {
  for (const code of [520, 522, 524]) {
    requests = []
    const page = createPage('nutrition')
    let uploads = 0, nav
    wx.uploadFile = options => { uploads++; reply(options, 'error', code) }
    wx.navigateTo = ({ url }) => { nav = url }
    page.data.selectedMealType = 'lunch'
    const pending = page.uploadImage('local.jpg')
    await tick()
    assert.equal(requests.length, 1)
    assert.equal(requests[0].data.quick_view, true)
    assert.equal(requests[0].data.card_images, false)
    reply(requests[0], { meals: [{ id: 'saved', meal_type: 'lunch', created_at: new Date().toISOString() }] })
    await pending
    assert.equal(uploads, 1)
    assert.match(nav, /mealId=saved/)
    assert.equal(storage.get('nutritionNeedsRefresh'), true)
  }
})

test('a new session never flashes a previous session’s meal cards', async () => {
  const page = createPage('nutrition')
  cache.writeSnapshot('nutrition:recent', { loginAt: 987, cards: [{ id: 'old' }] })
  page.loadData = async () => {}
  await page.initPage()
  assert.equal(page.data.meals.length, 0)
  assert.equal(page.data.showingRecent, false)
})

test('a timed-out meal read reconnects once within the existing budget, never on a model call or poll', async () => {
  const previousNow = Date.now
  let clock = previousNow()
  Date.now = () => clock
  try {
    const pending = api.getMeals({ compact: true })
    await tick()
    assert.equal(requests[0].timeout, 4000)
    clock += 4120
    requests[0].fail({ errMsg: 'request:fail timeout' })
    assert.equal(requests[1].timeout, 5880)
    assert.equal(requests[1].data.compact, true)
    requests[1].fail({ errMsg: 'request:fail timeout' })
    await assert.rejects(pending, error => error.code === 'TIMEOUT')
    assert.equal(requests.length, 2)
    for (const read of [api.getNutritionWeekly, () => api.getNutritionDailySummary('2026-12-13'), () => api.getMealDetail('id')]) {
      const next = read()
      await tick()
      const start = requests.length
      requests.at(-1).fail({ errMsg: 'request:fail timeout' })
      assert.equal(requests.length, start + 1)
      reply(requests.at(-1), {})
      await next
    }
    for (const operation of [() => api.getMealAnalysisStatus('id'), () => api.requestMealRecommendations('id')]) {
      const next = operation()
      await tick()
      const start = requests.length
      requests.at(-1).fail({ errMsg: 'request:fail timeout' })
      await assert.rejects(next, error => error.code === 'TIMEOUT')
      assert.equal(requests.length, start)
    }
  } finally {
    Date.now = previousNow
  }
})

test('meal previews are memory only, bound to login and use a fresh signed fallback once', async () => {
  const pictures = require('../utils/meal-images.js')
  const src = 'data:image/jpeg;base64,YmFzZTY0'
  const page = createPage('nutrition')
  page._loginAt = 123
  const first = page.loadRecentMeals()
  await tick()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].data.card_images, true)
  const row = { id: 'a', thumbnail_path: '/signed-first', thumbnail_preview: src }
  reply(requests[0], { meals: [row], total: 1 })
  await first
  assert.equal(page.data.meals[0].thumbnail_path, src)
  assert.equal(pictures.read(123).get('a'), src)
  assert.equal(pictures.read(456), null)
  const snapshot = cache.readSnapshot('nutrition:recent')
  assert.doesNotMatch(JSON.stringify(snapshot), /base64|signed-first|thumbnail/)
  const next = createPage('nutrition')
  const reload = next.initPage()
  await tick()
  assert.equal(next.data.meals[0].thumbnail_path, src)
  assert.equal(requests[1].data.card_images, false)
  reply(requests[1], { meals: [{ id: 'a', thumbnail_path: '/signed-later' }], total: 1, recorded_days: 0 })
  reply(requests[2], {})
  await reload
  assert.equal(requests.length, 3)
  assert.equal(next.data.meals[0].thumbnail_path, src)
  const event = { currentTarget: { dataset: { mealId: 'a' } } }
  next.onMealImageError(event)
  assert.match(next.patches.at(-1)['meals[0].thumbnail_path'], /signed-later$/)
  next.data.meals[0].thumbnail_path = next.patches.at(-1)['meals[0].thumbnail_path']
  next.onMealImageError(event)
  assert.equal(next.patches.at(-1)['meals[0].image_unavailable'], true)
  assert.equal(app.globalData.unavailableMealImages?.a, undefined)
  pictures.save(123, [{ id: 'a', thumbnail_path: src }])
  api.clearCache('/api/v1/nutrition')
  assert.equal(pictures.read(123), null)
})

test('only ten validated thumbnails can be reused, until expiry or logout', () => {
  const pictures = require('../utils/meal-images.js')
  const items = Array.from({ length: 12 }, (_, id) => ({ id, thumbnail_path: 'data:image/jpeg;base64,YQ==' }))
  const page = createPage('nutrition')
  const oldNow = Date.now
  try {
    pictures.save(123, items)
    assert.equal(pictures.read(123).size, 10)
    assert.equal(page.formatMealItem({ id: 1 }, pictures.read(123)).thumbnail_path, '')
    assert.match(page.formatMealItem({ id: 2, thumbnail_preview: 'data:text/html,test', thumbnail_path: '/thumb' }).thumbnail_path, /thumb$/)
    assert.equal(pictures.valid('data:image/jpeg;base64,' + 'A'.repeat(8193)), false)
    Date.now = () => oldNow() + 1800001
    assert.equal(pictures.read(123), null)
  } finally {
    Date.now = oldNow
    api.clearAllCache()
  }
  assert.equal(pictures.read(123), null)
})

test('after an upload, returning to a truncated preview starts pagination at page two', async () => {
  const page = createPage('nutrition')
  page.data.meals = Array.from({ length: 30 }, (_, id) => ({ id }))
  page.data.currentPage = 3
  page.data.hasMore = false
  wx.navigateTo = ({ fail }) => fail()
  page.openUploadedMeal({ id: 'latest' })
  assert.equal(page.data.meals.length, 10)
  assert.equal(page.data.currentPage, 1)
  assert.equal(page.data.hasMore, true)
  const more = page.loadMoreMeals()
  await tick()
  assert.equal(requests[0].data.page, 2)
  assert.equal(requests[0].data.card_images, true)
  reply(requests[0], { meals: [], total: 18 })
  await more
})

test('one first-page request returns the three previews and weekly count without waiting for daily totals', async () => {
  const page = createPage('nutrition')
  const load = page.initPage()
  await tick()
  const [images, daily] = requests
  assert.equal(requests.length, 2)
  assert.ok(images.url.endsWith('/meals'))
  assert.match(daily.url, /\/daily\//)
  assert.equal(images.data.card_images, true)
  assert.equal(images.data.quick_view, true)
  assert.equal(images.data.page_size, 10)
  assert.equal(images.data.preview_limit, 3)
  assert.equal(images.timeout, 4000)
  assert.equal(images.enableHttp2, true)
  const meals = Array.from({ length: 10 }, (_, i) => ({
    id: String(i + 1), thumbnail_path: '/photo-' + i,
    thumbnail_preview: i < 3 ? 'data:image/jpeg;base64,' + ['YQ==', 'Yg==', 'Yw=='][i] : null
  }))
  reply(images, { meals, recorded_days: 2, total: 21 })
  await tick()
  assert.equal(page.data.meals.length, 10)
  assert.equal(page.data.hasMore, true)
  assert.equal(page.data.summaryReady, false)
  assert.equal(page.data.recordedDays, 2)
  assert.equal(page.data.mealsReady, true)
  const previews = require('../utils/meal-images').read(123)
  assert.equal(previews.size, 3)
  for (let i = 0; i < 3; i++) {
    assert.equal(page.data.meals[i].thumbnail_path, meals[i].thumbnail_preview)
    assert.equal(previews.get(meals[i].id), meals[i].thumbnail_preview)
  }
  assert.equal(page.data.meals[9].thumbnail_path, '')
  observer.notify({ intersectionRatio: 0, dataset: { mealId: '10' } })
  observer.notify({ intersectionRatio: 1, dataset: { mealId: 'wrong' } })
  assert.equal(page.data.meals[9].thumbnail_path, '')
  observer.notify({ intersectionRatio: 1, dataset: { mealId: '10' } })
  assert.match(page.data.meals[9].thumbnail_path, /photo-9$/)
  assert.equal(page.patches.filter(p => p.meals).length, 1)
  assert.doesNotMatch(JSON.stringify(cache.readSnapshot('nutrition:recent')), /base64|photo-/)
  reply(daily, null)
  await load
  assert.equal(requests.length, 2)
})

test('one home preload is handed over in flight or ready, never across accounts', async () => {
  const { primeRecentMeals } = require('../utils/meal-feed')
  for (const ready of [true, false]) {
    requests = []
    api.clearAllCache()
    const page = createPage('nutrition')
    primeRecentMeals(123)
    primeRecentMeals(123)
    await tick()
    assert.equal(requests.length, 1)
    assert.equal(requests[0].data.preview_limit, 3)
    assert.equal(requests[0].timeout, 4000)
    const result = { meals: [{ id: 'a' }], recorded_days: 1, total: 1 }
    if (ready) {
      reply(requests[0], result)
      await tick()
    }
    const load = page.initPage()
    await tick()
    assert.equal(requests.filter(r => r.data.card_images).length, 1)
    assert.equal(requests.length, 2)
    assert.match(requests[1].url, /\/daily\//)
    if (!ready) reply(requests[0], result)
    reply(requests.at(-1), null)
    await load
    assert.equal(page.data.meals[0].id, 'a')
    assert.equal(page.data.recordedDays, 1)
  }
  primeRecentMeals(456)
  await tick()
  assert.equal(require('../utils/meal-images').take(123), null)
  reply(requests.at(-1), { meals: [] })
})

test('missing thumbnail previews use signed URLs without making a second batch', async () => {
  const page = createPage('nutrition')
  const first = page.loadRecentMeals()
  await tick()
  reply(requests[0], { meals: [{ id: 'a', thumbnail_path: '/thumb' }], total: 1 })
  await first
  assert.equal(requests.length, 1)
  assert.match(page.data.meals[0].thumbnail_path, /thumb$/)
})

test('expired or invalidated preload never restores old cards or old photos', async () => {
  const { primeRecentMeals } = require('../utils/meal-feed')
  const images = require('../utils/meal-images')
  primeRecentMeals(123)
  await tick()
  const now = Date.now
  try {
    Date.now = () => now() + 60001
    assert.equal(images.take(123), null)
  } finally { Date.now = now }
  const page = createPage('nutrition')
  page._loginAt = 123
  const first = page.loadRecentMeals()
  await tick()
  api.clearAllCache()
  requests.forEach(r => reply(r, { meals: [{ id: 'a', thumbnail_path: '/thumb' }], total: 1 }))
  await first
  assert.equal(page.data.meals.length, 0)
  assert.equal(images.read(123), null)
  assert.equal(cache.readSnapshot('nutrition:recent'), null)
})

test('return after mutation starts a fresh batch without waiting for stale daily and weekly reads', async () => {
  const page = createPage('nutrition')
  page._hasShownOnce = true
  const first = page.initPage()
  await tick()
  const [list, daily] = requests
  reply(list, { meals: [{ id: 'old', thumbnail_path: '/old', thumbnail_preview: 'data:image/jpeg;base64,YQ==' }], total: 1 })
  await tick()
  const weekly = requests[2]
  assert.match(weekly.url, /weekly$/)
  page.onHide()
  storage.set('nutritionNeedsRefresh', true)
  page.onShow()
  const fresh = page._loadPromise
  await tick()
  assert.equal(requests.length, 5)
  reply(requests[3], { meals: [{ id: 'new' }], recorded_days: 3, total: 1 })
  reply(requests[4], { meals_count: 2 })
  await fresh
  reply(weekly, { recorded_days: 6 })
  reply(daily, { meals_count: 1 })
  await first
  assert.equal(page.data.todaySummary.meals_count, 2)
  assert.equal(page.data.recordedDays, 3)
  assert.equal(page.data.meals[0].id, 'new')
  assert.equal(page.data.meals[0].thumbnail_path, '')
  assert.equal(page.data.loadError, '')
})

test('renewal during load retries only with a new session and never marks a dropped list fresh', async () => {
  const page = createPage('nutrition')
  const first = page.initPage()
  await tick()
  const old = requests.slice()
  api.clearAllCache()
  storage.set('authSessionV2', { ...storage.get('authSessionV2'), login_at: 456 })
  old.forEach(r => reply(r, { meals: [{ id: 'old' }], recorded_days: 1, total: 1 }))
  await tick()
  assert.equal(requests.length, 4)
  assert.equal(storage.get('nutritionLastRefresh'), undefined)
  assert.equal(page.data.meals.length, 0)
  requests.slice(2).forEach(r => reply(r, { meals: [{ id: 'new' }], recorded_days: 2, total: 1 }))
  await first
  assert.equal(page._loginAt, 456)
  assert.equal(page.data.meals[0].id, 'new')
  assert.equal(page.data.listLoading, false)
  assert.equal(page.data.loading, false)
  assert.equal(page.data.loadError, '')
  assert.equal(cache.readSnapshot('nutrition:recent').loginAt, 456)
  assert.ok(storage.get('nutritionLastRefresh'))
})

test('new pagination is not blocked by a previous pending page', async () => {
  const page = createPage('nutrition')
  page.data.meals = [{ id: 1 }]
  page.data.mealsReady = true
  const old = page.loadMoreMeals()
  await tick()
  const start = page.loadRecentMeals()
  await tick()
  reply(requests[1], { meals: [{ id: 2 }], total: 15 })
  await start
  const current = page.loadMoreMeals()
  await tick()
  assert.notEqual(current, old)
  reply(requests[0], { meals: [{ id: 3 }], total: 12 })
  await old
  assert.equal(page.data.loadingMore, true)
  reply(requests[2], { meals: [{ id: 4 }], total: 15 })
  await current
  assert.equal(page.data.loadingMore, false)
  assert.equal(page.data.currentPage, 2)
})

test('local timing panel never issues requests or stores header identifiers', async () => {
  const page = createPage('nutrition')
  const pending = page.loadRecentMeals()
  await tick()
  const meals = [1, 2, 3].map(id => ({ id, thumbnail_path: '/private-path' }))
  requests[0].success({ statusCode: 200, data: { meals, total: 3 }, profile: {
    domainLookupStart: 1000, domainLookupEnd: 1011, connectStart: 1011, connectEnd: 1421,
    requestStart: 1422, responseStart: 1535, responseEnd: 1532, peerIP: 'private-address'
  }, header: {
    'Server-Timing': 'cards;dur=11.1, app;dur=20.4', 'CF-RAY': 'private-id-HKG', 'Set-Cookie': 'secret'
  } })
  await pending
  let modal
  wx.showModal = options => { modal = options }
  for (const index of [0, 1, 1]) page.onMealImageLoad({ currentTarget: { dataset: { rank: index, mealId: index + 1 } } })
  page.showMealTiming()
  assert.doesNotMatch(modal.content, /前三图/)
  page.onMealImageLoad({ currentTarget: { dataset: { rank: 2, mealId: 3 } } })
  page.showMealTiming()
  assert.match(modal.content, /前三图/)
  assert.match(modal.content, /20\.4 ms/)
  assert.match(modal.content, /HKG/)
  assert.match(modal.content, /DNS 11 · 建连 410 · 等首包 113 ms/)
  assert.doesNotMatch(modal.content, /接收/)
  assert.doesNotMatch(JSON.stringify(page._lastRead), /private|secret|Cookie/)
  assert.equal(requests.length, 1)
  const refresh = page.loadRecentMeals()
  await tick()
  requests[1].success({ statusCode: 200, data: { meals, total: 3 }, header: { 'server-timing': 'app;dur=22.6' } })
  await refresh
  page.showMealTiming()
  assert.match(modal.content, /22\.6 ms/)
  assert.doesNotMatch(modal.content, /20\.4 ms|HKG/)
  assert.equal(requests.length, 2)
})

test('an exhausted first-page deadline finishes without an extra read', async () => {
  const page = createPage('nutrition')
  const now = Date.now
  const pending = page.loadRecentMeals()
  await tick()
  try {
    Date.now = () => now() + 10000
    requests[0].fail({ errMsg: 'request:fail timeout' })
    await assert.rejects(pending, error => error.code === 'TIMEOUT')
  } finally { Date.now = now }
  assert.equal(page.data.listLoading, false)
  assert.equal(requests.length, 1)
  assert.match(require('../utils/meal-feed').timingSummary(page._lastRead), /超时/)
})

test('ready prefetch commits cards, date, coverage and three photos together after auth', async () => {
  const { primeRecentMeals, timingSummary } = require('../utils/meal-feed')
  const page = createPage('nutrition')
  const src = 'data:image/jpeg;base64,' + 'A'.repeat(2800)
  const meals = Array.from({ length: 10 }, (_, id) => ({
    id: id + 1, thumbnail_path: '/signed-' + id, thumbnail_preview: id < 3 ? src : null
  }))
  cache.writeSnapshot('nutrition:recent', { loginAt: 123, cards: [{ id: 'stale' }] })
  primeRecentMeals(123)
  await tick()
  reply(requests[0], { meals, recorded_days: 4, total: 11 })
  await tick()
  let commit
  const set = page.setData.bind(page)
  page.setData = (patch, callback) => {
    set(patch)
    if (callback) commit = callback
  }
  const load = page.initPage(Date.now() - 50)
  assert.equal(page.patches.length, 0)
  await tick()
  assert.equal(page.patches.length, 1)
  assert.equal(page._lastRead.visible, undefined)
  assert.equal(page.data.meals.filter(row => row.thumbnail_path).length, 3)
  assert.equal(page.data.recordedDays, 4)
  assert.ok(page.data.currentWeekday && page.data.hasMore && page.data.mealsReady)
  assert.doesNotMatch(JSON.stringify(page.patches), /stale/)
  assert.ok(Buffer.byteLength(JSON.stringify(page.patches[0])) < 12000)
  commit()
  assert.equal(page._lastRead.prefetched, true)
  assert.ok(page._lastRead.visible >= 50)
  assert.match(timingSummary(page._lastRead), /进入到首屏文字/)
  assert.equal(page.patches.filter(p => p.meals).length, 1)
  assert.equal(page.data.meals.filter(row => row.thumbnail_path).length, 3)
  for (const meal of meals.slice(3)) observer.notify({ intersectionRatio: 0.1, dataset: { mealId: meal.id } })
  assert.equal(observer.stopped, true)
  assert.equal(page.data.meals.filter(row => row.thumbnail_path).length, 10)
  assert.match(page.data.meals[3].thumbnail_path, /signed-3$/)
  for (let rank = 0; rank < 3; rank++) {
    page.onMealImageLoad({ currentTarget: { dataset: { rank, mealId: rank + 1 } } })
  }
  assert.ok(page._lastRead.visibleThird >= 50)
  assert.match(timingSummary(page._lastRead), /进入到前三图加载/)
  assert.doesNotMatch(JSON.stringify(cache.readSnapshot('nutrition:recent')), /base64|signed/)
  assert.equal(requests.length, 2)
  reply(requests[1], null)
  await load
  page._hasShownOnce = true
  const count = page.patches.length
  page.onShow()
  assert.equal(page.patches.length, count)
  assert.equal(requests.length, 2)
  assert.match(timingSummary(page._lastRead), /本次回访/)
})

test('snapshot reuses fast prefetch and recovers failed prefetch with one image batch', async () => {
  const { primeRecentMeals, timingSummary } = require('../utils/meal-feed')
  for (const fail of [false, true]) {
    requests = []
    api.clearAllCache()
    const page = createPage('nutrition')
    cache.writeSnapshot('nutrition:recent', { loginAt: 123, cards: [{ id: 'old' }] })
    primeRecentMeals(123)
    const load = page.initPage()
    await tick()
    assert.equal(requests.length, 2)
    assert.equal(page.patches.length, 1)
    assert.equal(page.data.meals[0].id, 'old')
    assert.match(timingSummary(page._lastRead), /快照/)
    if (fail) {
      requests[0].fail({ errMsg: 'request:fail timeout' })
      await tick()
      assert.equal(requests.length, 3)
      assert.equal(requests[2].data.card_images, true)
      assert.equal(requests[2].data.preview_limit, 3)
      assert.equal(requests[2].enableHttp2, false)
    }
    reply(requests[fail ? 2 : 0], { meals: [{ id: 'new' }], total: 1, recorded_days: 3 })
    reply(requests[1], null)
    await load
    assert.equal(page.data.meals[0].id, 'new')
    assert.equal(page._lastRead.prefetched, false)
    assert.equal(page._lastRead.snapshot, true)
    assert.equal(page._lastRead.error, undefined)
  }
})

test('a slow prefetch stays single-flight until failure and never retries a stale session', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const { primeRecentMeals } = require('../utils/meal-feed')
  for (const mode of ['retry', 'original', 'invalidated', 'both-fail']) {
    requests = []
    api.clearAllCache()
    const page = createPage('nutrition')
    page._loginAt = 123
    page.data.mealsReady = true
    page.data.meals = [{ id: 'old' }]
    primeRecentMeals(123)
    await tick()
    assert.equal(requests.length, 1)
    assert.equal(requests[0].timeout, 4000)
    t.mock.timers.tick(2200)
    const job = page.loadRecentMeals()
    t.mock.timers.tick(1700)
    await tick()
    assert.equal(requests.length, 1)
    if (mode === 'original') {
      reply(requests[0], { meals: [{ id: 'fresh' }] })
      await job
      assert.equal(requests.length, 1)
      assert.equal(page.data.meals[0].id, 'fresh')
      continue
    }
    if (mode === 'invalidated') api.clearAllCache()
    t.mock.timers.tick(100)
    requests[0].fail({ errMsg: 'request:fail timeout' })
    if (mode === 'invalidated') {
      await assert.rejects(job, err => err.code === 'TIMEOUT')
      assert.equal(requests.length, 1)
      assert.equal(page.data.meals[0].id, 'old')
      continue
    }
    await tick()
    assert.equal(requests.length, 2)
    assert.ok(requests.every(r => r.method === 'GET' && r.data.card_images && r.data.preview_limit === 3))
    assert.equal(requests[1].enableHttp2, false)
    assert.ok(requests[1].timeout > 0 && requests[1].timeout <= 8200)
    if (mode === 'both-fail') {
      requests[1].fail({ errMsg: 'request:fail timeout' })
      await assert.rejects(job, err => err.code === 'TIMEOUT')
      assert.equal(page.data.meals[0].id, 'old')
    } else {
      reply(requests[1], { meals: [{ id: 'fresh' }] })
      await job
      assert.equal(page.data.meals[0].id, 'fresh')
    }
    assert.equal(requests.length, 2)
  }
})

test('deferred photos ignore replacement cards, new revisions and invalidation', async () => {
  const images = require('../utils/meal-images')
  for (const change of ['id', 'revision', 'generation', 'unload']) {
    api.clearAllCache()
    const page = createPage('nutrition')
    const meals = [1, 2, 3, 4].map(id => ({
      id, thumbnail_path: '/signed-' + id, thumbnail_preview: id < 4 ? 'data:image/jpeg;base64,YQ==' : null
    }))
    images.prime(123, async () => ({ meals, total: 4, recorded_days: 2 }))
    await tick()
    let commit
    const set = page.setData.bind(page)
    page.setData = (patch, callback) => {
      set(patch)
      if (callback) commit = callback
    }
    const load = page.initPage()
    await tick()
    reply(requests.at(-1), null)
    await load
    if (change === 'id') page.data.meals[3].id = 5
    if (change === 'revision') page._mealListRevision++
    if (change === 'generation') images.clear()
    if (change === 'unload') page.onUnload()
    commit()
    assert.equal(page.data.meals[3].thumbnail_path, '')
  }
})

test('a stale prefetch cannot block a valid fresh prime or supersede a new login', async () => {
  const images = require('../utils/meal-images')
  const now = Date.now
  try {
    images.prime(123, async () => ({ id: 'old' }))
    Date.now = () => now() + 60001
    images.prime(123, async () => ({ id: 'new' }))
    await tick()
    assert.equal(images.take(123).result.id, 'new')
    images.prime(123, async () => ({ id: 'old' }))
    images.prime(456, async () => ({ id: 'current' }))
    await tick()
    assert.equal(images.take(456).result.id, 'current')
  } finally { Date.now = now }
})

test('a new login on a retained tab hides the previous session before authentication', async () => {
  const page = createPage('nutrition')
  page._hasShownOnce = true
  page._loginAt = 123
  Object.assign(page.data, {
    ready: true, mealsReady: true, meals: [{ id: 'previous' }],
    summaryReady: true, todaySummary: { meals_count: 2 }
  })
  storage.set('authSessionV2', { ...storage.get('authSessionV2'), login_at: 456 })
  storage.set('nutritionLastRefresh', Date.now())
  const previous = app.whenAuthenticated
  try {
    app.whenAuthenticated = async () => ({ loginAt: 456 })
    const load = page.onShow()
    assert.equal(page.data.ready, false)
    assert.equal(page.data.meals.length, 0)
    assert.equal(page.data.todaySummary, null)
    await tick()
    assert.equal(page._loginAt, 456)
    for (const call of requests) reply(call, { meals: [{ id: 'current' }], total: 1, recorded_days: 2 })
    await load
    assert.equal(page.data.meals[0].id, 'current')
  } finally { app.whenAuthenticated = previous }
})

test('summary retry preserves successful meal cards, pagination and the original freshness window', async () => {
  const page = createPage('nutrition')
  const images = require('../utils/meal-images')
  images.prime(123, async () => ({ meals: [{ id: 'saved' }], recorded_days: 3, total: 30 }))
  await tick()
  const load = page.initPage()
  await tick()
  assert.equal(requests.length, 1)
  reply(requests[0], {}, 502)
  await load
  assert.equal(page.data.loadError, '今日汇总未更新，请重试')
  assert.equal(storage.get('nutritionLastRefresh'), undefined)
  const firstRead = page._lastRead
  const firstAt = page._failedReads.at
  page.data.currentPage = 2
  page.data.meals.push({ id: 'more' })
  const cards = page.data.meals
  const retry = page.retryLoadData()
  assert.equal(page.retryLoadData(), retry)
  await tick()
  assert.equal(requests.length, 2)
  assert.match(requests[1].url, /\/daily\//)
  assert.equal(page.data.listLoading, false)
  reply(requests[1], { meals_count: 2 })
  await retry
  assert.equal(page._lastRead, firstRead)
  assert.equal(page.data.currentPage, 2)
  assert.equal(page.data.meals, cards)
  assert.equal(page.data.todaySummary.meals_count, 2)
  assert.equal(page.data.loadError, '')
  assert.equal(storage.get('nutritionLastRefresh'), firstAt)
})

test('only missing statistics retry on return, then a second failure narrows the next retry', async () => {
  const page = createPage('nutrition')
  page._hasShownOnce = true
  require('../utils/meal-images').prime(123, async () => ({ meals: [{ id: 'saved' }], total: 1 }))
  await tick()
  const load = page.initPage()
  await tick()
  assert.equal(requests.length, 2)
  requests.forEach(r => reply(r, {}, 502))
  await load
  assert.equal(page.data.loadError, '今日汇总、近7天统计未更新，请重试')
  const retry = page.onShow()
  await tick()
  assert.equal(requests.length, 4)
  assert.ok(requests.every(r => !r.url.endsWith('/meals')))
  reply(requests.slice(2).find(r => r.url.endsWith('/weekly')), {}, 502)
  reply(requests.slice(2).find(r => r.url.includes('/daily/')), null)
  await retry
  assert.equal(page.data.loadError, '近7天统计未更新，请重试')
  const weekly = page.retryLoadData()
  await tick()
  assert.equal(requests.length, 5)
  assert.match(requests[4].url, /\/weekly$/)
  reply(requests[4], { recorded_days: 4 })
  await weekly
  assert.equal(page.data.recordedDays, 4)
  assert.equal(page.data.meals[0].id, 'saved')
  assert.equal(page.data.loadError, '')
})

test('a list-only failure leaves daily data intact, but invalidation or expiry forces a full read', async () => {
  for (const mode of ['retry', 'expired', 'mutation']) {
    const page = createPage('nutrition')
    let lists = 0, summaries = 0
    page.loadRecentMeals = async (_, { initial }) => {
      page.setData(initial)
      if (++lists === 1) throw { code: 'TIMEOUT' }
      return { hasCoverage: true }
    }
    page.loadTodaySummary = async () => { summaries++ }
    await page.initPage()
    assert.equal(page.data.loadError, '最近记录未更新，请重试')
    if (mode === 'expired') page._failedReads.at -= 600001
    if (mode === 'mutation') api.clearCache('/api/v1/nutrition')
    await page.retryLoadData()
    assert.equal(lists, 2)
    assert.equal(summaries, mode === 'retry' ? 1 : 2)
    assert.equal(page.data.loadError, '')
  }
})

test('stalled cold read retries the compact first page sequentially within the same deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const page = createPage('nutrition')
  const load = page.loadRecentMeals()
  await tick()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].timeout, 4000)
  assert.equal(requests[0].enableHttp2, true)
  t.mock.timers.tick(4020)
  await tick()
  assert.equal(requests.length, 1)
  requests[0].fail({ errMsg: 'request:fail timeout' })
  await tick()
  assert.equal(requests.length, 2)
  const extra = requests[1]
  assert.equal(extra.timeout, 5980)
  assert.equal(extra.enableHttp2, false)
  assert.equal(extra.data.preview_limit, 3)
  assert.equal(extra.data.page_size, 10)
  assert.deepEqual(extra.data, requests[0].data)
  const meals = Array.from({ length: 10 }, (_, i) => ({
    id: 'item' + i, thumbnail_path: '/signed-' + i, thumbnail_preview: i < 3 ? 'data:image/jpeg;base64,YQ==' : null
  }))
  reply(extra, { meals, total: 28, recorded_days: 2 })
  await load
  assert.ok(page.data.meals[0].thumbnail_path.startsWith('data:image/'))
  assert.equal(page.data.meals[9].thumbnail_path, '')
  observer.notify({ intersectionRatio: 1, dataset: { mealId: 'item9' } })
  assert.ok(page.data.meals[9].thumbnail_path.endsWith('/signed-9'))
  assert.equal(page.data.hasMore, true)
  assert.equal(page.data.recordedDays, 2)
  assert.match(require('../utils/meal-feed').timingSummary(page._lastRead), /首屏补读/)
  assert.equal(requests.length, 2)
})

test('transient gateway failures allow one attempt and retain rendered cards on a second failure', async () => {
  for (const code of [502, 504, 520, 522, 524]) {
    requests = []
    const page = createPage('nutrition')
    page.data.mealsReady = true
    page.data.meals = [{ id: 'retained' }]
    const load = page.loadRecentMeals()
    await tick()
    reply(requests[0], {}, code)
    await tick()
    assert.equal(requests.length, 2)
    requests[1].fail({ errMsg: 'request:fail timeout' })
    await assert.rejects(load, error => error.code === 'TIMEOUT')
    assert.equal(requests.length, 2)
    assert.equal(page.data.meals[0].id, 'retained')
    assert.equal(page.data.listLoading, false)
  }
})

test('cold backup skips auth and rate-limit failures, invalidated, hidden and submitting pages', async () => {
  for (const mode of [403, 429, 'invalidated', 'hidden', 'upload']) {
    requests = []
    const page = createPage('nutrition')
    const load = page.loadRecentMeals()
    await tick()
    if (mode === 'hidden') page.onHide()
    if (mode === 'invalidated') api.clearAllCache()
    if (mode === 'upload') page.data.submittingPhoto = true
    if (typeof mode === 'number') reply(requests[0], {}, mode)
    else requests[0].fail({ errMsg: 'request:fail timeout' })
    await assert.rejects(load, error => error.code === (typeof mode === 'number' ? mode : 'TIMEOUT'))
    assert.equal(requests.length, 1, String(mode))
  }
})

test('a rejected preload cannot retry a rate limit, errors never expose request credentials', async () => {
  const page = createPage('nutrition')
  page._loginAt = 123
  page.data.mealsReady = true
  page.data.meals = [{ id: 'kept' }]
  require('../utils/meal-feed').primeRecentMeals(123)
  const load = page.loadRecentMeals()
  await tick()
  reply(requests[0], {}, 429)
  await assert.rejects(load, err => err.code === 429)
  assert.equal(requests.length, 1)
  assert.equal(page.data.meals[0].id, 'kept')
  const failure = api.getMeals({})
  await tick()
  reply(requests[1], {}, 502)
  await assert.rejects(failure, e => !('tokenUsed' in e) && !JSON.stringify(e).includes('fixture'))
})

test('a recent failed preload counts as one attempt even when entering after the failure', async () => {
  for (const status of [429, 502]) {
    requests = []
    api.clearAllCache()
    const page = createPage('nutrition')
    page._loginAt = 123
    require('../utils/meal-feed').primeRecentMeals(123)
    await tick()
    reply(requests[0], {}, status)
    await tick()
    const load = page.loadRecentMeals()
    if (status === 429) {
      await assert.rejects(load, e => e.code === 429)
      assert.equal(requests.length, 1)
    } else {
      await tick()
      assert.equal(requests.length, 2)
      assert.equal(requests[1].enableHttp2, false)
      requests[1].fail({ errMsg: 'request:fail timeout' })
      await assert.rejects(load, e => e.code === 'TIMEOUT')
      assert.equal(requests.length, 2)
    }
  }
})

test('cold daily text can arrive first without another GET, never overriding a completed list', async () => {
  for (const order of ['early', 'late', 'failed-list', 'failed-summary']) {
    requests = []
    api.clearAllCache()
    const page = createPage('nutrition')
    const load = page.initPage()
    await tick()
    const [list, daily] = requests
    assert.equal(daily.data.recent_cards, true)
    assert.equal(daily.timeout, 10000)
    assert.equal(daily.enableHttp2, false)
    const early = { summary: { meals_count: 2 }, recent: { meals: [{ id: 'text', thumbnail_path: '/temporary' }] } }
    const final = { meals: [{ id: 'updated' }], total: 1, recorded_days: 2 }
    if (order === 'late') {
      reply(list, final)
      await tick()
    }
    if (order === 'failed-summary') reply(daily, {}, 502)
    else reply(daily, early)
    await tick()
    if (order === 'early' || order === 'failed-list') {
      assert.equal(page.data.meals[0].id, 'text')
      assert.equal(page.data.meals[0].thumbnail_path, '')
      assert.equal(page.data.listLoading, true)
      assert.equal(page.data.hasMore, false)
      assert.equal(page.data.todaySummary.meals_count, 2)
      assert.ok(page._lastRead.early >= 0)
    }
    if (order === 'failed-list') {
      reply(list, {}, 502)
      await tick()
      reply(requests[2], {}, 502)
      await load
      assert.match(page.data.meals[0].thumbnail_path, /temporary$/)
      assert.match(page.data.loadError, /最近记录/)
      assert.equal(cache.readSnapshot('nutrition:recent'), null)
    } else {
      if (order !== 'late') reply(list, final)
      await load
      assert.equal(page.data.meals[0].id, 'updated')
      assert.equal(requests.length, 2)
      assert.doesNotMatch(JSON.stringify(cache.readSnapshot('nutrition:recent')), /temporary/)
    }
  }
})

test('a text-only snapshot still requests previews and a hidden tail never loads after unload', async () => {
  const page = createPage('nutrition')
  cache.writeSnapshot('nutrition:recent', { loginAt: 123, cards: [{ id: 'kept' }] })
  const load = page.initPage()
  await tick()
  const [list, daily] = requests
  assert.equal(daily.data.recent_cards, true)
  assert.equal(daily.data.fast_view, true)
  assert.equal(daily.timeout, 10000)
  assert.equal(daily.enableHttp2, false)
  const meals = [1, 2, 3, 4].map(id => ({ id, thumbnail_path: '/signed' }))
  reply(list, { meals, total: 4, recorded_days: 0 })
  reply(daily, {})
  await load
  assert.equal(page.data.meals[3].thumbnail_path, '')
  page.onUnload()
  assert.equal(observer.stopped, true)
  observer.notify({ intersectionRatio: 1, dataset: { mealId: 4 } })
  assert.equal(page.data.meals[3].thumbnail_path, '')
})

test('first scroll groups remote thumbnails once, matches ids, falls back only in view and drops stale work', async () => {
  for (const mode of ['success', 'error', 'clear', 'unload']) {
    requests = []
    api.clearAllCache()
    const page = createPage('nutrition')
    page._visible = true
    page._loginAt = 123
    const load = page.loadRecentMeals()
    await tick()
    const src = 'data:image/jpeg;base64,YQ=='
    const meals = Array.from({ length: 10 }, (_, id) => ({
      id: String(id), thumbnail_path: '/sign-' + id, thumbnail_preview: id < 3 ? src : null
    }))
    reply(requests[0], { meals, total: 20, recorded_days: 2 })
    await load
    assert.equal(requests.length, 1)
    observer.notify({ intersectionRatio: 0.2, id: 'meal-card-3' })
    observer.notify({ intersectionRatio: 0.2, id: 'meal-card-4' })
    await tick()
    assert.equal(requests.length, 2)
    assert.equal(requests[1].data.preview_limit, 7)
    assert.equal(requests[1].data.preview_offset, 3)
    assert.equal(requests[1].data.fast_view, true)
    assert.equal(requests[1].timeout, 4000)
    if (mode === 'unload') page.onUnload()
    if (mode === 'clear') api.clearAllCache()
    if (mode === 'error') requests[1].fail({ errMsg: 'request:fail timeout' })
    else reply(requests[1], { meals: [
      { id: '9', thumbnail_preview: src }, { id: '3', thumbnail_preview: src },
      { id: 'wrong', thumbnail_preview: src }
    ] })
    await tick()
    const rows = page.data.meals
    assert.equal(requests.length, 2)
    if (mode === 'clear' || mode === 'unload') {
      assert.equal(rows[3].thumbnail_path, '')
      continue
    }
    assert.ok(rows[4].thumbnail_path.endsWith('/sign-4'))
    assert.equal(rows[5].thumbnail_path, '')
    if (mode === 'success') {
      assert.equal(rows[9].thumbnail_path, src)
      assert.equal(require('../utils/meal-images').read(123).get('3'), src)
      page.onMealImageError({ currentTarget: { dataset: { mealId: '3' } } })
    }
    assert.ok(rows[3].thumbnail_path.endsWith('/sign-3'))
    observer.notify({ intersectionRatio: 0.2, id: 'meal-card-5' })
    await tick()
    assert.ok(rows[5].thumbnail_path.endsWith('/sign-5'))
    assert.equal(requests.length, 2)
  }
})

function previewPage(prefix) {
  return {
    page: 1, page_size: 10, total: 18, recorded_days: 5,
    meals: Array.from({ length: 10 }, (_, i) => ({
      id: prefix + i, thumbnail_path: '/signed-' + i,
      thumbnail_preview: i < 3 ? 'data:image/jpeg;base64,YQ==' : null
    }))
  }
}

test('daily cards deliver all first images without waiting for or retrying the slower list', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const page = createPage('nutrition')
  const load = page.initPage()
  await tick()
  const [list, daily] = requests
  assert.equal(list.data.fast_view, true)
  assert.equal(daily.data.fast_view, true)
  t.mock.timers.tick(808)
  daily.success({
    statusCode: 200, header: { 'CF-Ray': 'secret-LAX', 'Server-Timing': 'app;dur=20.7' },
    data: { summary: { meals_count: 1 }, recent: previewPage('daily-') }
  })
  await load
  assert.equal(page.data.hasMore, true)
  assert.equal(page.data.recordedDays, 5)
  assert.equal(page.data.meals[0].id, 'daily-0')
  assert.equal(page.data.listLoading, false)
  assert.equal(page.data.loadError, '')
  assert.equal(page._lastRead.visible, 808)
  t.mock.timers.tick(15)
  for (const rank of [1, 2, 0]) {
    assert.match(page.data.meals[rank].thumbnail_path, /^data:image/)
    page.onMealImageLoad({ currentTarget: { dataset: { rank, mealId: 'daily-' + rank } } })
  }
  assert.equal(page._lastRead.visibleThird, 823)
  const msg = require('../utils/meal-feed').timingSummary(page._lastRead)
  assert.match(msg, /汇总带图请求 808 ms · LAX/)
  assert.doesNotMatch(msg, /secret/)
  assert.doesNotMatch(JSON.stringify(cache.readSnapshot('nutrition:recent')), /base64|signed-/)
  t.mock.timers.tick(3200)
  list.fail({ errMsg: 'request:fail timeout' })
  await tick()
  assert.equal(requests.length, 2)
  assert.equal(page.data.meals[0].id, 'daily-0')
})

test('an overview can rescue two transient list failures or arrive late without overwriting the winner', async () => {
  for (const mode of ['rescue', 'list', 'summary', 'expired']) {
    requests = []
    api.clearAllCache()
    const page = createPage('nutrition')
    const load = page.initPage()
    await tick()
    const [list, daily] = requests
    if (mode === 'expired') api.clearAllCache()
    if (mode === 'rescue') {
      reply(list, {}, 502)
      await tick()
      reply(requests[2], {}, 504)
      await tick()
    }
    if (mode === 'list') {
      reply(list, previewPage('list'))
      await tick()
    }
    reply(daily, { summary: null, recent: previewPage('daily') })
    await tick()
    if (mode === 'summary' || mode === 'expired') reply(list, previewPage('list'))
    await load
    assert.equal(requests.length, mode === 'rescue' ? 3 : 2)
    if (mode === 'expired') {
      assert.equal(page.data.meals.length, 0)
      assert.equal(cache.readSnapshot('nutrition:recent'), null)
    } else {
      assert.equal(page.data.loadError, '')
      assert.equal(page.data.meals[0].id, mode === 'list' ? 'list0' : 'daily0')
      assert.equal(page.data.recordedDays, 5)
    }
  }
})

test('only a complete memory hit for the first three IDs suppresses preview reads', async () => {
  const images = require('../utils/meal-images')
  for (const ids of [['item2'], ['item0', 'item1', 'item2'], ['x', 'item1', 'item2']]) {
    requests = []
    api.clearAllCache()
    const page = createPage('nutrition')
    const stored = previewPage('item').meals.map(({ id }) => ({ id }))
    cache.writeSnapshot('nutrition:recent', { loginAt: 123, cards: stored })
    images.save(123, ids.map(id => ({ id, thumbnail_path: 'data:image/jpeg;base64,YQ==' })))
    const load = page.initPage()
    await tick()
    const [list, daily] = requests
    const complete = ids.includes('item0')
    assert.equal(list.data.card_images, !complete)
    assert.equal(!!daily.data.recent_cards, !complete)
    if (complete) assert.equal(daily.timeout, 6000)
    reply(list, previewPage('item'))
    reply(daily, null)
    await load
    assert.equal(requests.length, 2)
  }
})

test('a malformed daily page cannot win over the list, but an actually empty page can', async () => {
  for (const mode of ['hollow', 'negative', 'duplicate', 'missing', 'empty']) {
    api.clearAllCache()
    requests = []
    const page = createPage('nutrition')
    const load = page.initPage()
    await tick()
    const [list, daily] = requests
    const recent = previewPage('daily')
    if (mode === 'hollow' || mode === 'empty') recent.meals = []
    if (mode === 'empty') recent.total = 0
    if (mode === 'negative') recent.total = -1
    if (mode === 'duplicate') recent.meals[1].id = recent.meals[0].id
    if (mode === 'missing') delete recent.meals[1].id
    reply(daily, { summary: { meals_count: 1 }, recent })
    await tick()
    assert.equal(page.data.mealsReady, mode === 'empty', mode)
    reply(list, previewPage('valid'))
    await load
    assert.equal(page.data.meals[0]?.id, mode === 'empty' ? undefined : 'valid0')
    assert.equal(page.data.todaySummary.meals_count, 1)
    assert.equal(requests.length, 2)
  }
})

test('a late overview can repair only missing previews by ID without touching loaded cards or pagination', async () => {
  const page = createPage('nutrition')
  const load = page.initPage()
  await tick()
  const [list, daily] = requests
  const recent = previewPage('same')
  const cards = previewPage('same')
  cards.meals[0].thumbnail_preview = null
  cards.meals[1].thumbnail_preview = null
  cards.meals[2].thumbnail_preview = 'data:image/jpeg;base64,Yg=='
  reply(list, cards)
  await tick()
  page.onMealImageLoad({ currentTarget: { dataset: { mealId: 'same1', rank: 1 } } })
  page.data.currentPage = 2
  recent.meals[0].total_calories = 999
  recent.meals.reverse()
  recent.meals = [...recent.meals.slice(-3), ...recent.meals.slice(0, -3)]
  reply(daily, { summary: null, recent })
  await load
  const [first, second, third] = page.data.meals
  assert.equal(first.id, 'same0')
  assert.equal(first.thumbnail_path, 'data:image/jpeg;base64,YQ==')
  assert.equal(require('../utils/meal-images').read(123).get('same0'), first.thumbnail_path)
  assert.notEqual(first.total_calories, 999)
  assert.match(second.thumbnail_path, /signed-1$/)
  assert.equal(third.thumbnail_path, 'data:image/jpeg;base64,Yg==')
  assert.equal(page.data.currentPage, 2)
  assert.equal(requests.length, 2)
  page.onMealImageError({ currentTarget: { dataset: { mealId: 'same0' } } })
  assert.match(page.data.meals[0].thumbnail_path, /signed-0$/)
})

test('a changed stored login drops both responses even without explicit cache invalidation', async () => {
  for (const mode of ['renewed', 'logout']) {
    api.clearAllCache()
    requests = []
    storage.get('authSessionV2').login_at = 123
    const page = createPage('nutrition')
    const load = page.initPage()
    await tick()
    const [list, daily] = requests
    if (mode === 'renewed') storage.get('authSessionV2').login_at = 456
    else storage.delete('authSessionV2')
    reply(list, previewPage('old'))
    reply(daily, { summary: { meals_count: 18 }, recent: previewPage('old') })
    await tick()
    assert.equal(page.data.meals.length, 0)
    assert.equal(page.data.todaySummary, null)
    assert.equal(cache.readSnapshot('nutrition:recent'), null)
    if (mode === 'renewed') {
      assert.equal(requests.length, 4)
      reply(requests[2], previewPage('new'))
      reply(requests[3], { summary: null, recent: null })
      await load
      assert.equal(page._loginAt, 456)
      assert.equal(page.data.meals[0].id, 'new0')
    } else {
      await load
      assert.equal(requests.length, 2)
      assert.ok(page.data.authError)
    }
  }
})

test('recent previews require a local opt-in and never retain signed paths, temp files or a fourth photo', () => {
  const pictures = require('../utils/meal-images')
  const src = 'data:image/jpeg;base64,YQ=='
  const rows = [src, 'wxfile://local', '/signed?secret', src].map((thumbnail_path, id) => ({ id, thumbnail_path }))
  pictures.save(123, rows)
  assert.equal(pictures.localEnabled(), false)
  assert.equal(cache.readSnapshot('nutrition:topPreviews'), null)
  pictures.setLocalEnabled(true)
  assert.deepEqual([...pictures.localPreviews(123)], [['0', src]])
  assert.equal(pictures.localPreviews(456), null)
  assert.doesNotMatch(JSON.stringify(cache.readSnapshot('nutrition:topPreviews')), /signed|wxfile|secret/)
  pictures.setLocalEnabled(false)
  assert.equal(cache.readSnapshot('nutrition:topPreviews'), null)
  assert.equal(pictures.localEnabled(), false)
})

test('opt-in images pair with same-day text by ID, survive network failure and keep visible stale state', async () => {
  const pictures = require('../utils/meal-images')
  const src = 'data:image/jpeg;base64,YQ=='
  const ids = [3, 1, 2, 4]
  pictures.setLocalEnabled(true)
  cache.writeSnapshot('nutrition:recent', { loginAt: 123, cards: ids.map(id => ({ id })) })
  cache.writeSnapshot('nutrition:topPreviews', { loginAt: 123, items: [1, 2, 3, 4].map(id => [String(id), src]) })
  const page = createPage('nutrition')
  const load = page.initPage()
  await tick()
  assert.deepEqual(page.data.meals.map(row => row.thumbnail_path), [src, src, src, ''])
  ids.slice(0, 3).forEach((mealId, rank) => page.onMealImageLoad({ currentTarget: { dataset: { rank, mealId } } }))
  assert.equal(page._lastRead.restoredThird, true)
  assert.match(require('../utils/meal-feed').timingSummary(page._lastRead), /本机快照/)
  assert.equal(requests[0].data.card_images, true)
  reply(requests[0], {}, 502)
  reply(requests[1], {}, 504)
  await tick()
  reply(requests[2], {}, 504)
  await load
  assert.match(page.data.loadError, /未更新/)
  assert.equal(page.data.showingRecent, true)
  assert.equal(page.data.meals[0].thumbnail_path, src)
  assert.equal(storage.has('nutritionLastRefresh'), false)
})

test('clear, day rollover and login removal invalidate local previews including queued writes', async () => {
  const pictures = require('../utils/meal-images')
  const key = cache.SNAPSHOT_PREFIX + 'nutrition:topPreviews'
  const save = () => pictures.save(123, [{ id: 1, thumbnail_path: 'data:image/jpeg;base64,YQ==' }])
  pictures.setLocalEnabled(true)
  save()
  api.clearCache('/api/v1/nutrition')
  assert.equal(pictures.localPreviews(123), null)
  save()
  await new Promise(resolve => setTimeout(resolve, 5))
  storage.get(key).day = '1990-01-01'
  pictures.pruneLocal()
  assert.equal(storage.has(key), false)
  save()
  require('../utils/auth').clearAuthSession()
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(storage.has(key), false)
  assert.equal(pictures.localEnabled(), false)
})

test('a matching prefetch finishes cards, coverage and totals without any request after opening', async () => {
  const { primeRecentMeals } = require('../utils/meal-feed')
  for (const state of ['empty', 'full', 'wrong-day', 'malformed']) {
    api.clearAllCache()
    requests = []
    const page = createPage('nutrition')
    primeRecentMeals(123)
    await tick()
    const day = formatLocalDate()
    assert.equal(requests[0].data.summary_date, day)
    const summary = { meals_count: 2, total_calories: 300, total_protein: 5, targets: { calories: 1200 } }
    reply(requests[0], {
      meals: [{ id: 'fresh' }], total: 1, recorded_days: 1,
      summary_date: state === 'wrong-day' ? '2000-01-01' : day,
      summary: state === 'empty' ? null : state === 'malformed' ? {} : summary
    })
    await tick()
    const load = page.initPage()
    await tick()
    if (state === 'wrong-day' || state === 'malformed') {
      assert.equal(requests.length, 2)
      assert.ok(requests[1].url.includes('/daily/'))
      reply(requests[1], { ...summary, total_calories: 600 })
    } else assert.equal(requests.length, 1)
    await load
    assert.equal(page.data.summaryReady, true)
    assert.equal(page.data.loading, false)
    assert.equal(page.data.meals[0].id, 'fresh')
    if (state === 'empty') assert.equal(page.data.todaySummary, null)
    else assert.equal(page.data.calorieProgressText, state === 'full' ? '25%' : '50%')
    assert.equal(page.data.loadError, '')
    assert.ok(!JSON.stringify(cache.readSnapshot('nutrition:recent')).includes('targets'))
    page.onUnload()
  }
})

test('the first complete list resolves the page even if daily hangs or fails, late daily cannot overwrite it', async () => {
  for (const failFirst of [false, true]) {
    api.clearAllCache()
    requests = []
    const page = createPage('nutrition')
    const load = page.initPage()
    await tick()
    const [list, daily] = requests
    if (failFirst) daily.fail({ errMsg: 'request:fail timeout' })
    await tick()
    reply(list, {
      meals: [{ id: 'new' }], recorded_days: 2, total: 1,
      summary_date: formatLocalDate(), summary: { meals_count: 3, total_calories: 750 }
    })
    await tick()
    assert.equal(page.data.loading, false)
    assert.equal(page.data.todaySummary.meals_count, 3)
    if (!failFirst) reply(daily, { summary: { meals_count: 1 }, recent: { meals: [{ id: 'stale' }] } })
    await load
    await tick()
    assert.equal(page.data.loadError, '')
    assert.equal(page.data.todaySummary.meals_count, 3)
    assert.equal(page.data.meals[0].id, 'new')
    assert.equal(requests.length, 2)
    page.onUnload()
  }
})

test('a one-minute-old homepage response can paint while offline without reusing signatures or claiming freshness', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const images = require('../utils/meal-images')
  const src = 'data:image/jpeg;base64,YQ=='
  const meals = ['a', 'b', 'c', 'd'].map((id, i) => ({
    id, thumbnail_path: '/private-fallback', thumbnail_preview: i < 3 ? src : null
  }))
  images.prime(123, async () => ({ meals, total: 4, recorded_days: 2 }))
  await tick()
  t.mock.timers.tick(61000)
  const page = createPage('nutrition')
  const load = page.initPage()
  await tick()
  assert.equal(page.data.showingRecent, true)
  assert.deepEqual(page.data.meals.map(row => row.thumbnail_path), [src, src, src, ''])
  assert.ok(!JSON.stringify(page.data.meals).includes('private-fallback'))
  assert.equal(page._lastRead.restored, true)
  assert.equal(page._lastRead.prefetched, undefined)
  requests.forEach(r => reply(r, {}, 503))
  await load
  assert.equal(page.data.meals[0].id, 'a')
  assert.match(page.data.loadError, /未更新/)
  assert.equal(cache.readSnapshot('nutrition:recent'), null)
  assert.equal(storage.get('nutritionLastRefresh'), undefined)
  assert.equal(requests.length, 2)
  page.onUnload()
})

test('long idle, new login, logout and yesterday never restore a prepared image', async t => {
  const images = require('../utils/meal-images')
  const start = new Date()
  start.setHours(23, 58, 0, 0)
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: start.getTime() })
  for (const mode of ['idle', 'change', 'clear', 'midnight']) {
    images.prime(123, async () => ({ meals: [{ id: 'a' }] }))
    await tick()
    t.mock.timers.tick(mode === 'idle' ? 1800001 : mode === 'midnight' ? 86400000 : 60001)
    if (mode === 'clear') api.clearAllCache()
    assert.equal(images.take(mode === 'change' ? 456 : 123), null)
  }
})

test('failed manual refresh preserves the same-day opt-in previews, mutation still clears both snapshots', async () => {
  const images = require('../utils/meal-images')
  images.setLocalEnabled(true)
  const src = 'data:image/jpeg;base64,YQ=='
  images.save(123, [{ id: 'a', thumbnail_path: src }])
  cache.writeSnapshot('nutrition:recent', { loginAt: 123, cards: [{ id: 'a' }] })
  const page = createPage('nutrition')
  page._loginAt = 123
  page._today = formatLocalDate()
  wx.stopPullDownRefresh = () => {}
  const load = page.onPullDownRefresh()
  await tick()
  assert.ok(requests[0].data.card_images)
  requests.forEach(r => reply(r, {}, 503))
  await load
  assert.equal(images.localPreviews(123).get('a'), src)
  assert.equal(cache.readSnapshot('nutrition:recent').cards[0].id, 'a')
  api.clearCache('/api/v1/nutrition')
  assert.equal(images.localPreviews(123), null)
  assert.equal(cache.readSnapshot('nutrition:recent'), null)
  page.onUnload()
})

test('deferred downloads wait for foreground and avoid competing with a photo upload', async () => {
  const page = createPage('nutrition')
  page._loginAt = 123
  page._visible = true
  page._hasShownOnce = true
  page._today = formatLocalDate()
  page.data.ready = true
  storage.set('nutritionLastRefresh', Date.now())
  const load = page.loadRecentMeals()
  await tick()
  const meals = Array.from({ length: 10 }, (_, i) => ({ id: String(i), thumbnail_path: '/thumb' + i }))
  reply(requests[0], { meals, total: 10, recorded_days: 2 })
  await load
  page.onHide()
  observer.notify({ intersectionRatio: 0.3, id: 'meal-card-3' })
  await tick()
  assert.equal(requests.length, 1)
  assert.equal(page.data.meals[3].thumbnail_path, '')
  page.onShow()
  await tick()
  assert.equal(requests.length, 2)
  page.data.submittingPhoto = true
  reply(requests[1], { meals: [{ id: '3', thumbnail_preview: 'data:image/jpeg;base64,YQ==' }] })
  await tick()
  assert.equal(page.data.meals[3].thumbnail_path, '')
  page.finishPhotoSelection()
  assert.ok(page.data.meals[3].thumbnail_path.startsWith('data:image/jpeg'))
  assert.equal(requests.length, 2)
  page.onUnload()
})

test('a local upload can stand in for a missing inline image on refresh, falling back once on failure', async () => {
  const page = createPage('nutrition')
  page._loginAt = 123
  const item = { id: 'mine', meal_type: 'lunch', thumbnail_path: '/first', analysis_status: 'processing' }
  wx.navigateTo = () => {}
  page.openUploadedMeal(item, 'wxfile://temp-photo')
  const load = page.loadRecentMeals()
  await tick()
  reply(requests[0], { meals: [{ ...item, thumbnail_path: '/fresh' }], total: 1, recorded_days: 1 })
  await load
  assert.equal(page.data.meals[0].thumbnail_path, 'wxfile://temp-photo')
  assert.ok(!JSON.stringify(cache.readSnapshot('nutrition:recent')).includes('temp-photo'))
  page.onMealImageError({ currentTarget: { dataset: { mealId: 'mine' } } })
  assert.equal(page._uploadedPhoto, null)
  assert.ok(page.data.meals[0].thumbnail_path.endsWith('/fresh'))
  page.onUnload()
})
