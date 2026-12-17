const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const storage = new Map()
const app = { globalData: { isLoggedIn: true }, whenAuthenticated: async () => ({ loginAt: 4123 }) }
let getNetworkChange, reads, writes
global.getApp = () => app
global.wx = {
  getAccountInfoSync: () => ({ miniProgram: { envVersion: 'trial' } }),
  getStorageSync: k => storage.get(k), setStorageSync: (k, v) => storage.set(k, v),
  removeStorageSync: k => storage.delete(k), getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
  onNetworkStatusChange(cb) { getNetworkChange = cb },
  request: o => reads.push(o), uploadFile: o => { writes.push(o) },
  login: o => o.success({ code: 'fixture-code' }), showToast() {}
}
const config = require('../utils/config')
const api = require('../utils/request')
const routes = require('../utils/api-route')
const auth = require('../utils/auth')
const feed = require('../utils/meal-feed')
const { formatLocalDate } = require('../utils/date')
const tick = () => new Promise(resolve => setImmediate(resolve))
const success = (r, data, direct = true) => r.success({
  statusCode: 200, data, header: direct ? { 'X-Health-Route': 'direct' } : {}
})
const old = config.API_BASE_URL
const direct = config.DIRECT_API_BASE_URL
const page = () => {
  let definition
  global.Page = value => { definition = value }
  const path = require.resolve('../pages/nutrition/nutrition.js')
  delete require.cache[path]
  require(path)
  return { ...definition, _isActive: true, _visible: true, data: structuredClone(definition.data),
    setData(patch, callback) { Object.assign(this.data, patch); callback?.() } }
}
const completeCards = () => ({
  page: 1, page_size: 10, total: 3, recorded_days: 3, summary_date: formatLocalDate(), summary: null,
  meals: ['a', 'b', 'c'].map(id => ({ id, thumbnail_preview: 'data:image/jpeg;base64,YQ==' }))
})

routes.start()
beforeEach(() => {
  reads = []
  writes = []
  getNetworkChange()
  api.clearAllCache()
  storage.clear()
  storage.set('authSessionV2', {
    access_token: 'fixture', auth_mode: 'fixed_miniprogram', login_at: 4123, expires_at: Date.now() + 86400000
  })
})

test('fast complete response uses one read, exposes only the route and timings', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const tab = page()
  const load = tab.initPage()
  await tick()
  assert.equal(reads.length, 1)
  assert.equal(reads[0].url, direct + '/api/v1/nutrition/meals')
  assert.equal(reads[0].timeout, 2500)
  assert.equal(reads[0].enableHttp2, true)
  t.mock.timers.tick(400)
  success(reads[0], completeCards())
  await load
  t.mock.timers.tick(5000)
  await tick()
  assert.equal(reads.length, 1)
  assert.equal(tab.data.summaryReady, true)
  assert.equal(tab.data.loadError, '')
  assert.equal(routes.writeBase(), direct)
  assert.match(feed.timingSummary(tab._lastRead), /香港直连/)
  assert.doesNotMatch(feed.timingSummary(tab._lastRead), /fixture|https|header/i)
  tab.onUnload()
})

test('slower reads hedge via the original domain and suppress a third request when it wins', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const tab = page()
  const load = tab.initPage()
  await tick()
  t.mock.timers.tick(749)
  await tick()
  assert.equal(reads.length, 1)
  t.mock.timers.tick(1)
  await tick()
  assert.equal(reads.length, 2)
  assert.ok(reads[1].url.startsWith(old + '/api/v1/nutrition/daily/'))
  success(reads[1], { summary: null, recent: completeCards() }, false)
  await load
  assert.equal(tab.data.meals.length, 3)
  reads[0].fail({ errMsg: 'request:fail timeout' })
  await tick()
  assert.equal(reads.length, 2)
  assert.equal(tab.data.loadError, '')
  tab.onUnload()
})

test('domain rejection or a gateway failure falls back once for reads and pauses until network change', async () => {
  for (const mode of ['blocked', 'timeout', 'gateway']) {
    getNetworkChange()
    reads = []
    const job = api.getMealDetail('fixture')
    await tick()
    assert.ok(reads[0].url.startsWith(direct + '/'))
    if (mode === 'gateway') reads[0].success({ statusCode: 502, data: {} })
    else reads[0].fail({ errMsg: mode === 'timeout' ? 'request:fail timeout' : 'url not in domain list' })
    assert.equal(reads.length, 2)
    assert.equal(reads[1].url, old + '/api/v1/nutrition/meals/fixture')
    success(reads[1], { ok: true }, false)
    assert.equal((await job).ok, true)
    assert.equal(routes.available(), false)
    assert.equal(routes.writeBase(), old)
  }
  getNetworkChange()
  assert.equal(routes.available(), true)
  assert.equal(routes.writeBase(), old)
})

test('late callbacks cannot change a new network, leak a token after sign-out or bypass rate limits', async () => {
  const request = api.getMealDetail('fixture')
  await tick()
  getNetworkChange()
  success(reads[0], { id: 'fixture' })
  await request
  assert.equal(routes.writeBase(), old)
  const denied = api.getMealDetail('fixture')
  await tick()
  reads[1].success({ statusCode: 429, data: {} })
  await assert.rejects(denied, e => e.code === 429)
  assert.equal(reads.length, 2)
  const changed = api.getMealDetail('fixture')
  await tick()
  storage.delete('authSessionV2')
  reads[2].fail({ errMsg: 'request:fail timeout' })
  await assert.rejects(changed)
  assert.equal(reads.length, 3)
})

test('a domain rejected before the first packet preserves the original preload deadline', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  feed.primeRecentMeals(4123)
  await tick()
  assert.equal(reads.length, 1)
  assert.equal(reads[0].timeout, 2500)
  t.mock.timers.tick(4)
  reads[0].fail({ errMsg: 'request:fail url not in domain list' })
  await tick()
  assert.equal(reads.length, 2)
  assert.equal(reads[1].url, old + '/api/v1/nutrition/meals')
  assert.equal(reads[1].timeout, 3996)
  assert.equal(reads[1].enableHttp2, true)
  assert.deepEqual(reads[1].data, reads[0].data)
  success(reads[1], completeCards(), false)
  await tick()
  const tab = page()
  await tab.initPage()
  assert.equal(tab._lastRead.prefetched, true)
  assert.equal(tab.data.meals.length, 3)
  assert.equal(tab.data.loadError, '')
  assert.equal(reads.length, 2)
  assert.equal(routes.writeBase(), old)
  tab.onUnload()
})

test('a rejected domain does not resend on behalf of a different session', async () => {
  feed.primeRecentMeals(4123)
  await tick()
  storage.delete('authSessionV2')
  reads[0].fail({ errMsg: 'request:fail url not in domain list' })
  await tick()
  assert.equal(reads.length, 1)
  assert.equal(routes.available(), false)
})

test('login readiness probe is anonymous and a one-time code is never replayed after a network error', async () => {
  storage.clear()
  const job = auth.ensureAuthenticated()
  await tick()
  assert.equal(reads.length, 1)
  assert.equal(reads[0].url, direct + '/ready')
  assert.equal(reads[0].header, undefined)
  assert.equal(reads[0].data, undefined)
  success(reads[0], { status: 'ready' })
  await tick()
  assert.equal(reads[1].url, direct + '/api/v1/auth/miniprogram-login')
  reads[1].fail({ errMsg: 'request:fail timeout' })
  await assert.rejects(job, e => e.code === 'TIMEOUT')
  assert.equal(reads.length, 2)
  assert.equal(routes.writeBase(), old)
})

test('a missing allowlist selects the original login before a code is sent, no concurrent repeats', async () => {
  storage.clear()
  const first = auth.ensureAuthenticated()
  const second = auth.ensureAuthenticated()
  await tick()
  assert.equal(reads.length, 1)
  reads[0].fail({ errMsg: 'request:fail url not in domain list' })
  await tick()
  assert.equal(reads[1].url, old + '/api/v1/auth/miniprogram-login')
  success(reads[1], { access_token: 'fixture', auth_mode: 'fixed_miniprogram', expires_in: 3600 }, false)
  await Promise.all([first, second])
  assert.equal(reads.length, 2)
})

test('a slow startup check releases the login code once and can still verify the next route', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  storage.clear()
  const login = auth.ensureAuthenticated()
  await tick()
  assert.equal(reads.length, 1)
  assert.ok(reads[0].timeout > 1600)
  t.mock.timers.tick(1600)
  await tick()
  assert.equal(reads[1].url, old + '/api/v1/auth/miniprogram-login')
  success(reads[0], { status: 'ready' })
  success(reads[1], { access_token: 'fixture', auth_mode: 'fixed_miniprogram', expires_in: 3600 }, false)
  await login
  assert.equal(reads.length, 2)
  assert.equal(routes.writeBase(), direct)
})

test('a transient readiness failure still lets a real meal read prove the route while the original read starts', async () => {
  const probe = routes.prepareLogin()
  reads[0].fail({ errMsg: 'request:fail timeout' })
  await probe
  assert.equal(routes.writeBase(), old)
  const tab = page()
  const load = tab.initPage()
  await tick()
  assert.equal(reads[1].url, direct + '/api/v1/nutrition/meals')
  assert.ok(reads[2].url.startsWith(old + '/api/v1/nutrition/daily/'))
  success(reads[1], completeCards())
  await load
  assert.equal(routes.writeBase(), direct)
  success(reads[2], { summary: null, recent: completeCards() }, false)
  tab.onUnload()
})

test('a delayed readiness reply cannot enable uploads on a different network', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const originalProbe = routes.prepareLogin()
  t.mock.timers.tick(1600)
  await originalProbe
  assert.equal(routes.canWaitForList(), false)
  getNetworkChange()
  success(reads[0], { status: 'ready' })
  assert.equal(routes.directReady(), false)
  assert.equal(routes.mediaBase(), old)
  assert.equal(routes.canWaitForList(), true)
  const secondProbe = routes.prepareLogin()
  success(reads[1], { status: 'ready' })
  await secondProbe
  assert.equal(routes.directReady(), true)
  assert.equal(routes.mediaBase(), direct)
})

test('outages back off progressively, but explicit WeChat domain blocks stay paused', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  for (const interval of [3000, 15000, 60000, 300000]) {
    routes.failed(routes.current())
    t.mock.timers.tick(interval - 1)
    assert.equal(routes.available(), false)
    t.mock.timers.tick(1)
    assert.equal(routes.available(), true)
  }
  routes.succeeded(routes.current(), { 'x-health-route': 'direct' })
  routes.failed(routes.current())
  t.mock.timers.tick(3000)
  assert.equal(routes.available(), true)
  const probe = routes.prepareLogin()
  reads[0].fail({ errMsg: 'request:fail url not in domain list' })
  await probe
  t.mock.timers.tick(299999)
  assert.equal(routes.available(), false)
  t.mock.timers.tick(1)
  assert.equal(routes.available(), true)
})

test('writes and upload use only verified routes and never replay network failures', async () => {
  routes.succeeded(routes.current(), { 'x-health-route': 'direct' })
  const operation = api.requestMealRecommendations('fixture')
  await tick()
  assert.equal(reads[0].method, 'POST')
  assert.ok(reads[0].url.startsWith(direct + '/'))
  reads[0].fail({ errMsg: 'request:fail timeout' })
  await assert.rejects(operation)
  assert.equal(reads.length, 1)
  assert.equal(routes.writeBase(), old)

  for (const allowed of [false, true]) {
    const initial = config.DIRECT_MEDIA_ENABLED
    try {
      config.DIRECT_MEDIA_ENABLED = allowed
      getNetworkChange()
      routes.succeeded(routes.current(), { 'X-Health-Route': 'direct' })
      const base = allowed ? direct : old
      const suffix = '/api/v1/nutrition/media?signature=fixture&path=a%2Bb'
      assert.equal(api.resolveApiUrl(suffix), base + suffix)
      const job = api.uploadMeal('synthetic.jpg', 'lunch', { loginAt: 4123 })
      await tick()
      assert.equal(writes.length, 1)
      assert.equal(writes[0].url, base + '/api/v1/nutrition/upload')
      writes[0].fail({ errMsg: 'uploadFile:fail timeout' })
      await assert.rejects(job)
      assert.equal(writes.length, 1)
      writes = []
    } finally { config.DIRECT_MEDIA_ENABLED = initial }
  }
})

test('a transient failure before receiving a WeChat code can recover with one probe and one exchange', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  storage.clear()
  let n = 0
  t.mock.method(wx, 'login', options => {
    if (++n === 1) options.fail({ errMsg: 'login:fail network busy' })
    else options.success({ code: 'new-code' })
  })
  const attempts = [auth.ensureAuthenticated(), auth.ensureAuthenticated()]
  await tick()
  assert.equal(reads.length, 1)
  success(reads[0], { status: 'ready' })
  t.mock.timers.tick(320)
  await tick()
  assert.equal(n, 2)
  assert.equal(reads.length, 2)
  assert.deepEqual(reads[1].data, { code: 'new-code' })
  success(reads[1], { access_token: 'fixture', auth_mode: 'fixed_miniprogram', expires_in: 3600 })
  await Promise.all(attempts)
  assert.equal(writes.length, 0)
})

test('explicit WeChat login denial does not retry or exchange a code', async t => {
  storage.clear()
  routes.succeeded(routes.current(), { 'X-Health-Route': 'direct' })
  const login = t.mock.method(wx, 'login', options => options.fail({ errMsg: 'login:fail auth denied' }))
  await assert.rejects(auth.ensureAuthenticated(), { code: 'WECHAT_LOGIN_FAILED' })
  assert.equal(login.mock.callCount(), 1)
  assert.equal(reads.length, 0)
})
