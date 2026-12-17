const { test } = require('node:test')
const assert = require('node:assert/strict')
const { buildSnackDetail } = require('../pages/nutrition-detail/snack-detail')

let definition
const titles = []
global.Page = page => { definition = page }
global.getApp = () => ({ globalData: {} })
global.wx = {
  getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
  getStorageSync: key => key === 'authSessionV2' ? {
    access_token: 'fixture', auth_mode: 'fixed_miniprogram', login_at: 42, expires_at: Date.now() + 86400000
  } : null,
  removeStorageSync() {},
  setNavigationBarTitle: ({ title }) => titles.push(title)
}
require('../pages/nutrition-detail/nutrition-detail')

const creatine = { food_name: 'CGN 微粉化一水肌酸', estimated_weight: 5 }
const whey = { food_name: 'CGN 100% 分离乳清蛋白粉', estimated_weight: 30, protein: 27 }
const snack = {
  id: 'snack', meal_type: 'snack', meal_time: '2026-12-15T16:30:00+08:00',
  analysis_status: 'completed', recommendation_status: 'completed', recipes_status: 'completed',
  ai_analysis: { _source: 'manual_supplement', preset: 'non_resistance', external_id: 'private-key' },
  food_items: [creatine], total_calories: 0, total_protein: 0, total_carbs: 0, total_fat: 0
}

function detail() {
  titles.length = 0
  return {
    ...definition, data: { ...structuredClone(definition.data), mealId: snack.id },
    _isActive: true, _isVisible: true, updates: [],
    setData(patch, done) {
      this.updates.push(patch)
      Object.assign(this.data, patch)
      done?.()
    }
  }
}

test('a manual snack skips analysis work, poster state and recipe polling even with legacy status fields', () => {
  const page = detail()
  page.processNextMealRecipes = page.startRecommendationPolling = () => assert.fail('Unexpected recipe work')
  page.applyMealData({ ...snack, recipes_status: 'pending', poster_url: '/unused',
    ai_analysis: { ...snack.ai_analysis, recommendations: { summary: 'x'.repeat(5000) } } })
  page.onShow()
  assert.deepEqual(titles, ['加餐详情'])
  assert.equal(page.data.meal.snack.items[0].grams, '5')
  assert.deepEqual(page.data.meal.snack.totals, [{ label: '热量', unit: '千卡', value: '0' }])
  assert.equal(page.data.posterGenerationBlocked, true)
  assert.equal(page.data.showRecommendationSection, false)
  assert.equal(page.data.analysis, null)
  assert.equal(page.updates.length, 1)
  assert.ok(Buffer.byteLength(JSON.stringify(page.updates[0])) < 800)
  assert.doesNotMatch(JSON.stringify(page.updates), /private-key|unused|nutrientGrid|dailyProgress/)
  assert.equal(page.onShareAppMessage().path, '/pages/nutrition-detail/nutrition-detail?mealId=snack')
  assert.equal(page.onShareAppMessage().title, '我的加餐记录')
  page.onUnload()
})

test('a refreshed snack displays the recorded grams separately from protein without adding the preset twice', () => {
  const page = detail()
  page.applyMealData(snack)
  page.applyMealData({ ...snack, food_items: [whey, creatine], total_calories: 110, total_protein: 27,
    ai_analysis: { ...snack.ai_analysis, preset: 'resistance', identified_foods: [creatine] },
    notes: '训练后' })
  const { items, totals, notes } = page.data.meal.snack
  assert.deepEqual(items.map(item => [item.name, item.brand, item.grams, item.kind]), [
    ['分离乳清蛋白粉', 'CGN 100%', '30', 'shaker'], ['微粉化一水肌酸', 'CGN', '5', 'scoop']
  ])
  assert.deepEqual(totals.map(item => [item.label, item.value]), [['热量', '110'], ['蛋白质', '27']])
  assert.equal(notes, '训练后')
  assert.deepEqual(titles, ['加餐详情'])
})

test('incomplete and legacy snacks omit missing data, preserve decimal weights and never invent a serving', () => {
  const sparse = buildSnackDetail({ meal_type: 'snack', food_items: [null, {}],
    ai_analysis: { identified_foods: [{ name: '蛋白粉', weight_g: '30.5' }, { name: '肌酸' }] },
    total_calories: null, total_protein: '  ', total_carbs: false, total_fat: -1 })
  assert.deepEqual(sparse.items.map(item => item.grams), ['30.5', ''])
  assert.deepEqual(sparse.totals, [])
  assert.deepEqual(buildSnackDetail({ ...snack, food_items: [] }).items, [])
  assert.equal(buildSnackDetail({ ...snack, ai_analysis: {}, current_ai_model: 'available' }).items.length, 1)
})

test('every historical snack uses the compact view regardless of media, source and legacy analyses', () => {
  const old = { ...snack, ai_analysis: null }
  const page = detail()
  page.processNextMealRecipes = page.startRecommendationPolling = () => assert.fail('Snack started recipe work')
  for (const evidence of [
    { photo_path: '/image', thumbnail_path: '/thumb' }, { thumbnail_path: '/thumb' }, { ai_model: 'legacy' },
    { ai_analysis: { _source: 'photo' } }, { analysis_quality: { overall_confidence: 'high' } },
    { recipes_status: 'processing' }, { recommendations: { summary: '旧建议' } },
    { meal_type: '加餐' }, { meal_type: 'SNACK' }
  ]) {
    page.applyMealData({ ...old, ...evidence })
    page.onShow()
    assert.equal(page.data.meal.snack.items[0].grams, '5')
    assert.equal(page.data.mealTypeLabel, '加餐')
    assert.equal(page.data.analysis, null)
    assert.equal(page.data.showRecommendationSection, false)
    if (evidence.thumbnail_path) assert.match(page.data.meal.photo_path, /thumb$/)
  }
  assert.deepEqual(titles, ['加餐详情'])
})

test('legacy photo items and estimates survive, main meals keep the analysis view', () => {
  const page = detail()
  const record = { ...snack, food_items: [], ai_analysis: {}, photo_path: '/image',
    analysis: { identified_foods: [{ name: '香蕉', weight_g: 90 }] },
    nutrition_analysis: { overall_score: 82 } }
  page.applyMealData(record)
  assert.equal(page.data.meal.snack.items[0].name, '香蕉')
  assert.equal(page.data.meal.snack.estimated, true)
  assert.equal(page.data.analysis, null)
  for (const meal_type of ['breakfast', 'lunch', 'dinner']) {
    page.applyMealData({ ...record, meal_type })
    assert.equal(page.data.meal.snack, undefined)
    assert.equal(page.data.analysis.nutrition_analysis.overall_score, 82)
  }
  assert.deepEqual(titles, ['加餐详情', '饮食详情'])
})

test('a history card supplies the type when its older detail has none, explicit types still win', () => {
  const page = detail()
  page.loadMealDetail = () => {}
  page.onLoad({ mealId: snack.id, mealType: 'snack' })
  assert.equal(page.data.mealTypeLabel, '加餐')
  assert.equal(page.data.loading, true)
  page.applyMealData({ ...snack, meal_type: undefined })
  assert.equal(page.data.meal.snack.items[0].kind, 'scoop')
  assert.equal(page.data.meal.snack.estimated, false)
  page.applyMealData({ ...snack, meal_type: 'lunch' })
  assert.equal(page.data.mealTypeLabel, '午餐')
  assert.equal(page.data.meal.snack, undefined)
})

test('unfinished photo snacks keep the snack title and never request meal recommendations', () => {
  for (const [status, visible] of [['pending', 'processing'], ['processing', 'processing'], ['failed', 'failed']]) {
    const page = detail()
    page.scheduleCorePoll = () => {}
    page.applyMealData({ ...snack, analysis_status: status, recipes_status: 'pending', photo_path: '/photo' })
    assert.equal(page.data.analysisStatus, visible)
    assert.equal(page.data.mealTypeLabel, '加餐')
    assert.equal(page.data.recommendationPolling, false)
    assert.equal(page.onShareAppMessage().title, '我的加餐记录')
    page.onUnload()
  }
})
