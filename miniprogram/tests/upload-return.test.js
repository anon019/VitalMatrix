const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')

let app, storage, requests, nav, upload
const local = 'wxfile://temp/meal.jpg'
const pending = {
  id: 'mock', meal_type: 'lunch', analysis_status: 'processing',
  thumbnail_path: '/signed-thumb', photo_path: '/private-photo'
}
const complete = {
  ...pending, analysis_status: 'completed', total_calories: 278, total_protein: 5,
  ai_analysis: { nutrition_analysis: { overall_rating: '良好', overall_score: 83 } }
}
global.getApp = () => app
global.wx = {
  getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
  getStorageSync: key => storage.get(key),
  setStorageSync: (key, value) => storage.set(key, value),
  removeStorageSync: key => storage.delete(key),
  getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
  request: options => requests.push(options),
  uploadFile: options => { assert.equal(upload, undefined); upload = options },
  navigateTo: options => { nav = options },
  showToast() {}
}

function page(name) {
  let definition
  global.Page = value => { definition = value }
  const id = require.resolve(`../pages/${name}/${name}.js`)
  delete require.cache[id]
  require(id)
  return {
    ...definition, data: structuredClone(definition.data), _isActive: true, _loginAt: 123,
    setData(patch, done) {
      for (const [key, value] of Object.entries(patch)) {
        if (key === 'meals[0]') this.data.meals[0] = value
        else if (key.startsWith('meals[0].')) this.data.meals[0][key.slice(9)] = value
        else this.data[key] = value
      }
      done?.()
    }
  }
}

function enterDetail(events = nav?.events) {
  const detail = page('nutrition-detail')
  detail.scheduleCorePoll = () => {}
  detail.getOpenerEventChannel = () => ({
    emit(name, payload) {
      assert.doesNotMatch(JSON.stringify(payload), /photo|thumb|wxfile|ai_analysis/)
      events[name](payload)
    }
  })
  detail.onLoad({ mealId: pending.id })
  return detail
}

beforeEach(() => {
  app = { globalData: { isLoggedIn: true } }
  storage = new Map([['authSessionV2', {
    access_token: 'fixture', auth_mode: 'fixed_miniprogram',
    login_at: 123, expires_at: Date.now() + 86400000
  }]])
  requests = []
  nav = upload = undefined
})

test('the new card shows the local image and receives completed values before any list refresh', async () => {
  const list = page('nutrition')
  list.data.selectedMealType = 'lunch'
  const job = list.uploadImage(local)
  await new Promise(resolve => setImmediate(resolve))
  upload.success({ statusCode: 201, data: JSON.stringify(pending) })
  await job
  assert.equal(list.data.meals[0].thumbnail_path, local)
  assert.equal(list.data.meals[0].analysis_status, 'processing')
  const detail = enterDetail()
  assert.equal(detail.data.localPhoto, local)
  assert.equal(app.globalData.openingMeal, undefined)
  detail.applyMealData(complete)
  detail.onUnload()
  const row = list.data.meals[0]
  assert.equal(row.thumbnail_path, local)
  assert.equal(row.analysis_status, undefined)
  assert.equal(row.total_calories, 278)
  assert.equal(row.overall_score, 83)
  assert.equal(storage.get('nutritionNeedsRefresh'), true)
  assert.doesNotMatch(JSON.stringify([...storage]), /wxfile|private-photo|signed-thumb/)
  assert.equal(requests.length, 0)
})

test('a missing temporary photo falls back once and terminal events preserve the replacement', () => {
  const list = page('nutrition')
  list.openUploadedMeal(pending, local)
  const detail = enterDetail()
  const event = { currentTarget: { dataset: { mealId: pending.id } } }
  list.onMealImageError(event)
  assert.match(list.data.meals[0].thumbnail_path, /signed-thumb$/)
  detail.applyMealData(complete)
  assert.match(list.data.meals[0].thumbnail_path, /signed-thumb$/)
  list.onMealImageError(event)
  assert.equal(list.data.meals[0].image_unavailable, true)
  assert.equal(list.data.meals[0].thumbnail_path, '')
})

test('a failed direct image can use the same media signature on the original host exactly once', () => {
  const routes = require('../utils/api-route')
  const { DIRECT_API_BASE_URL: direct, API_BASE_URL: original } = require('../utils/config')
  const suffix = '/api/v1/nutrition/media?path=a%2Fb&signature=test%2Ba%3D'
  const list = page('nutrition')
  const event = { currentTarget: { dataset: { mealId: pending.id } } }
  list.data.meals = [{ id: pending.id, thumbnail_path: direct + suffix }]
  list.onMealImageError(event)
  assert.equal(list.data.meals[0].thumbnail_path, original + suffix)
  assert.equal(list.data.meals[0].image_unavailable, false)
  list.onMealImageError(event)
  assert.equal(list.data.meals[0].image_unavailable, true)

  const detail = page('nutrition-detail')
  detail.data.mealId = pending.id
  detail.data.meal = { id: pending.id, photo_path: direct + suffix }
  detail.onImageError()
  assert.equal(detail.data.meal.photo_path, original + suffix)
  assert.equal(detail.data.imageLoadFailed, false)
  detail.onImageError()
  assert.equal(detail.data.imageLoadFailed, true)
  detail.data.posterUrl = detail.data.posterDisplayUrl = direct + suffix
  detail.onPosterImageError()
  assert.equal(detail.data.posterUrl, original + suffix)
  assert.equal(detail.data.posterDisplayUrl, original + suffix)
  assert.equal(requests.length, 0)
  for (const src of [original + suffix, direct + '.invalid' + suffix, direct + '/api/v1/nutrition/upload', local, null]) {
    assert.equal(routes.originalMedia(src), '')
  }
})

test('changing the signature does not turn a broken poster into an unbounded series of refreshes', () => {
  const { DIRECT_API_BASE_URL: direct } = require('../utils/config')
  const detail = page('nutrition-detail')
  let refreshes = 0
  const link = n => direct + '/api/v1/nutrition/media?path=poster&signature=' + n
  detail.data.posterDisplayUrl = detail.data.posterUrl = link(0)
  detail.refreshPosterUrl = async () => {
    detail.data.posterDisplayUrl = detail.data.posterUrl = link(++refreshes)
  }
  for (let i = 0; i < 6; i++) detail.onPosterImageError()
  assert.equal(refreshes, 1)
  assert.equal(detail.data.posterImageLoading, false)
  assert.ok(detail.data.posterImageError)
  assert.equal(requests.length, 0)
})

test('the timer stops at upload acknowledgement if analysis was already complete', async t => {
  const start = Date.now()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  const list = page('nutrition')
  const job = list.uploadImage(local)
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(241)
  upload.success({ statusCode: 201, data: JSON.stringify(complete) })
  await job
  t.mock.timers.tick(800)
  const detail = page('nutrition-detail')
  detail.loadMealDetail = () => {}
  detail.onLoad({ mealId: pending.id })
  let message
  wx.showModal = options => { message = options.content }
  detail.showAnalysisTiming()
  assert.match(message, /完整结果 241 ms/)
  assert.doesNotMatch(message, /已等待/)
  detail.onUnload()
})

test('stale or mismatched analysis events cannot replace newer cards or a new session', () => {
  for (const change of ['meal', 'replaced', 'revision', 'unloaded', 'session']) {
    const list = page('nutrition')
    list.openUploadedMeal(pending, local)
    if (change === 'replaced') list.data.meals[0].id = 'new'
    if (change === 'revision') list._mealListRevision++
    if (change === 'unloaded') list.onUnload()
    if (change === 'session') storage.get('authSessionV2').login_at = 456
    nav.events.uploadFinished(change === 'meal' ? { ...complete, id: 'other' } : complete)
    assert.equal(list.data.meals[0].analysis_status, 'processing', change)
  }
})

test('cross-day and logged-out handoffs lose the local photo, shared detail has no return channel', () => {
  for (const change of ['shared', 'stale', 'reset', 'logout']) {
    const list = page('nutrition')
    list.openUploadedMeal(pending, local)
    if (change === 'shared') delete app.globalData.openingMeal
    if (change === 'stale') app.globalData.openingMeal.day = '1900-01-01'
    if (change === 'reset') list.resetSessionView()
    if (change === 'logout') storage.clear()
    const detail = page('nutrition-detail')
    detail.getOpenerEventChannel = () => assert.fail('unexpected handoff')
    detail.loadMealDetail = () => {}
    detail.onLoad({ mealId: pending.id })
    assert.ok(!detail.data.localPhoto)
    assert.equal(detail.data.openingCard, null)
    assert.equal(app.globalData.openingMeal, undefined)
  }
})

test('the first status read starts after 300 ms, stays single-flight and propagates terminal failure', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const list = page('nutrition')
  list.openUploadedMeal(pending, local)
  const detail = page('nutrition-detail')
  detail.getOpenerEventChannel = () => ({ emit: (name, result) => nav.events[name](result) })
  detail.onLoad({ mealId: pending.id })
  detail.onShow()
  const tick = () => new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(299)
  await tick()
  assert.equal(requests.length, 0)
  t.mock.timers.tick(1)
  await tick()
  assert.equal(requests.length, 1)
  assert.match(requests[0].url, /analysis-status$/)
  assert.equal(requests[0].method, 'GET')
  t.mock.timers.tick(5000)
  await tick()
  assert.equal(requests.length, 1)
  requests[0].success({ statusCode: 200, data: { analysis_status: 'processing' } })
  await tick()
  t.mock.timers.tick(1999)
  await tick()
  assert.equal(requests.length, 1)
  t.mock.timers.tick(1)
  await tick()
  assert.equal(requests.length, 2)
  requests[1].success({ statusCode: 200, data: { analysis_status: 'failed' } })
  await tick()
  assert.equal(list.data.meals[0].analysis_status, 'failed')
  assert.equal(list.data.meals[0].thumbnail_path, local)
  assert.equal(detail._coreTimer, null)
  assert.equal(requests.length, 2)
})

test('session changes during upload or while viewing details cannot leak local data to another login', async () => {
  const list = page('nutrition')
  const job = list.uploadImage(local)
  await new Promise(resolve => setImmediate(resolve))
  storage.get('authSessionV2').login_at = 456
  upload.success({ statusCode: 201, data: JSON.stringify(pending) })
  await job
  assert.equal(nav, undefined)
  assert.equal(list.data.meals.length, 0)
  assert.equal(app.globalData.openingMeal, undefined)
  storage.get('authSessionV2').login_at = 123
  list.openUploadedMeal(pending, local)
  const detail = enterDetail({ uploadFinished: () => assert.fail('unexpected cross-account event') })
  storage.get('authSessionV2').login_at = 456
  detail.applyMealData(complete)
  assert.equal(storage.get('nutritionNeedsRefresh'), undefined)
  assert.equal(list.data.meals[0].analysis_status, 'processing')
})

test('returning to details preserves the same session and clears a signed poster and photo after logout', () => {
  const list = page('nutrition')
  list.openUploadedMeal(pending, local)
  const detail = enterDetail()
  detail.applyMealData({ ...complete, poster_url: '/poster' })
  detail.onHide()
  detail.onShow()
  assert.equal(detail.data.localPhoto, local)
  assert.ok(detail.data.posterUrl)
  assert.ok(detail.data.analysis)
  detail.onHide()
  storage.clear()
  detail.onShow()
  assert.equal(detail.data.meal, null)
  assert.equal(detail.data.analysis, null)
  assert.equal(detail.data.localPhoto, '')
  assert.equal(detail.data.posterUrl, '')
  assert.equal(detail.data.mealId, '')
  assert.equal(detail._uploadChannel, null)
  assert.equal(detail._isActive, false)
  assert.equal(requests.length, 0)
})

for (const operation of ['detail', 'core', 'recommendation']) {
  test('a late ' + operation + ' response cannot expose a previous login', async () => {
    const list = page('nutrition')
    list.openUploadedMeal(pending, local)
    const detail = enterDetail({ uploadFinished: () => assert.fail('unexpected cross-account event') })
    detail._recommendationPollStartedAt = Date.now()
    const read = operation === 'detail' ? detail.loadMealDetail({ force: true, silent: true })
      : operation === 'core' ? detail.pollCoreStatus() : detail.pollRecommendationStatus()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(requests.length, 1)
    storage.get('authSessionV2').login_at = 456
    requests[0].success({ statusCode: 200, data: operation === 'detail' ? complete : {
      analysis_status: 'processing', preview: { foods: ['米饭'] }, recipes_status: 'completed'
    } })
    await read
    assert.equal(detail.data.meal, null)
    assert.equal(detail.data.localPhoto, '')
    assert.equal(detail.data.preview, null)
    assert.equal(detail.data.analysis, null)
    assert.equal(detail._uploadChannel, null)
    assert.equal(detail._coreTimer, null)
    assert.equal(detail._recommendationPollTimer, null)
    assert.equal(requests.length, 1)
  })
}

test('a rejected upload never resends a photo using a replacement session', async () => {
  const list = page('nutrition')
  const job = list.uploadImage(local)
  await new Promise(resolve => setImmediate(resolve))
  const active = storage.get('authSessionV2')
  active.login_at = 456
  active.access_token = 'replacement'
  upload.success({ statusCode: 401 })
  await job
  assert.equal(storage.get('authSessionV2'), active)
  assert.equal(requests.length, 0)
  assert.equal(list.data.submittingPhoto, false)
  assert.equal(nav, undefined)
})

test('a replacement login during compression prevents even the first upload', async () => {
  const list = page('nutrition')
  const active = storage.get('authSessionV2')
  list._loginAt = active.login_at = 456
  await list.uploadImage(local, 123)
  assert.equal(upload, undefined)
  assert.equal(list.data.submittingPhoto, false)
  assert.equal(requests.length, 0)
  assert.equal(nav, undefined)
})

test('a completed inline result updates the list and detail without a separate GET', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const list = page('nutrition')
  list.openUploadedMeal(pending, local)
  const detail = page('nutrition-detail')
  detail.getOpenerEventChannel = () => ({ emit: (name, result) => nav.events[name](result) })
  detail.onLoad({ mealId: pending.id })
  detail.onShow()
  const tick = () => new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(300)
  await tick()
  assert.equal(requests.length, 1)
  assert.deepEqual(requests[0].data, { include_meal: true, wait_ms: 3500 })
  requests[0].success({ statusCode: 200, data: {
    meal_id: pending.id, analysis_status: 'processing', waited_ms: 1855,
    preview: { foods: ['米饭'], total_calories: 277 }
  } })
  await tick()
  assert.equal(detail.data.preview.calories, '277')
  t.mock.timers.tick(199)
  await tick()
  assert.equal(requests.length, 1)
  t.mock.timers.tick(1)
  await tick()
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[1].data, { include_meal: true, seen_preview: true, wait_ms: 3500 })
  requests[1].success({ statusCode: 200, data: {
    meal_id: pending.id, analysis_status: 'completed', meal: complete, waited_ms: 2140
  } })
  await tick()
  assert.equal(list.data.meals[0].total_calories, 278)
  assert.equal(list.data.meals[0].thumbnail_path, local)
  assert.equal(detail.data.meal.total_calories, '278')
  assert.equal(detail.data.analysisStatus, 'completed')
  assert.equal(detail.data.preview, null)
  assert.equal(detail._coreTimer, null)
  assert.equal(requests.length, 2)
  detail.onUnload()
})

test('an interrupted wait uses a short status read next and mismatched embedded meals fall back to the correct id', async () => {
  const list = page('nutrition')
  list.openUploadedMeal(pending, local)
  const detail = enterDetail()
  detail.onShow()
  const tick = () => new Promise(resolve => setImmediate(resolve))
  const first = detail.pollCoreStatus()
  await tick()
  requests[0].fail({ errMsg: 'request:fail timeout' })
  await first
  const second = detail.pollCoreStatus()
  await tick()
  assert.equal(requests[1].data.wait_ms, 0)
  requests[1].success({ statusCode: 200, data: {
    meal_id: 'other', analysis_status: 'completed', meal: { ...complete, id: 'other' }
  } })
  await second
  assert.equal(detail.data.analysisStatus, 'processing')
  const third = detail.pollCoreStatus()
  await tick()
  requests[2].success({ statusCode: 200, data: {
    meal_id: pending.id, analysis_status: 'completed', meal: { ...complete, id: 'other', total_calories: 100 }
  } })
  await tick()
  assert.ok(requests[3].url.endsWith('/meals/mock'))
  requests[3].success({ statusCode: 200, data: complete })
  await third
  assert.equal(detail.data.meal.total_calories, '278')
  assert.equal(requests.length, 4)
  assert.ok(requests.every(r => r.method === 'GET'))
  detail.onUnload()
})

test('analysis timing stays local and contains only elapsed time across upload, preview and completion', async t => {
  const start = Date.now()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  const list = page('nutrition')
  list._preparingAt = start - 85
  const saving = list.uploadImage(local)
  const tick = () => new Promise(resolve => setImmediate(resolve))
  await tick()
  t.mock.timers.tick(320)
  upload.success({ statusCode: 201, data: JSON.stringify(pending) })
  await saving
  const detail = enterDetail()
  detail.onShow()
  t.mock.timers.tick(900)
  const read = detail.pollCoreStatus()
  await tick()
  requests[0].success({ statusCode: 200, data: { analysis_status: 'processing', preview: {
    foods: ['private-food-name'], total_calories: 650
  } } })
  await read
  t.mock.timers.tick(500)
  detail.applyMealData(complete)
  const messages = []
  wx.showModal = opts => messages.push(opts.content)
  detail.showAnalysisTiming()
  assert.match(messages[0], /准备图片 85 ms/)
  assert.match(messages[0], /上传及保存 320 ms/)
  assert.match(messages[0], /初步估算 900 ms/)
  assert.match(messages[0], /完整结果 1805 ms/)
  assert.doesNotMatch(messages[0], /private|fixture|wxfile|mock|650|278/i)
  assert.equal(requests.length, 1)
  detail.onUnload()
  detail.showAnalysisTiming()
  assert.equal(detail._analysisTiming, null)
  assert.equal(messages.length, 1)
})
