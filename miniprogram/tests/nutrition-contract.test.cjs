const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

function pageWith(api = {}) {
  let definition
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,
    '../pages/nutrition-detail/nutrition-detail.js'), 'utf8'), {
    Page: value => { definition = value },
    require: id => id.endsWith('/view-state.js') ? require('../utils/view-state.js') : ({ resolveApiUrl: value => value || '', clearCache() {}, ...api }),
    console: { warn() {}, error() {} }, setTimeout, clearTimeout,
  })
  return Object.assign(definition, {
    data: { ...definition.data, mealId: 'test-meal', recommendationStatus: 'processing', recipesStatus: 'processing' },
    _isActive: true, _isVisible: true,
    _recommendationPollStartedAt: Date.now(),
    setData(update, callback) { Object.assign(this.data, update); callback?.() },
  })
}

test('detail reads score and recommendations from ai_analysis', () => {
  const page = pageWith()
  page.applyMealData({
    id: 'test-meal', meal_type: 'breakfast', meal_time: '2026-09-06T08:00:00+08:00',
    recommendation_status: 'completed',
    ai_analysis: {
      nutrition_analysis: { overall_score: 68, overall_rating: '一般' },
      recommendations: { summary: 'Test recommendation', next_meal_recipes: [] },
    },
  })
  assert.equal(page.data.analysis.nutrition_analysis.overall_score, 68)
  assert.equal(page.data.analysis.recommendations.summary, 'Test recommendation')
})

test('completed status retries when detail refresh fails', async () => {
  const page = pageWith({ getMealAnalysisStatus: async () => ({ recommendation_status: 'completed' }) })
  page.loadMealDetail = async () => false
  let scheduled = 0
  page.scheduleRecommendationPoll = () => scheduled++
  await page.pollRecommendationStatus()
  assert.equal(page.data.recommendationStatus, 'processing')
  assert.equal(scheduled, 1)
  assert.equal(page._recommendationPollPromise, null)
})

test('completed detail ends polling without scheduling another request', async () => {
  const page = pageWith({ getMealAnalysisStatus: async () => ({ recommendation_status: 'completed' }) })
  page.loadMealDetail = async () => { page.data.recipesStatus = 'completed'; return true }
  page.scheduleRecommendationPoll = () => assert.fail('Should not schedule after successful refresh')
  await page.pollRecommendationStatus()
  assert.equal(page._recommendationPollPromise, null)
})

test('personal food items take precedence without applying a second shared-meal factor', () => {
  const page = pageWith()
  page.applyMealData({
    total_calories: 950, total_protein: 48, total_sodium: 900,
    food_items: [
      { food_name: '烤香肠', estimated_weight: 50, calories: 190, protein: 10, sodium: 700, fiber: null, vitamin_b12: 0.25 },
      { food_name: '米饭', estimated_weight: 100, calories: 116, protein: null, sodium: 20, fiber: 1.5, vitamin_b12: null }
    ],
    ai_analysis: {
      analysis_quality: { portion_assumption: '家庭共餐·个人份，按实际分食估算。' },
      nutrition_summary: { estimate_note: '已折算个人摄入，非整桌总量。' },
      identified_foods: [{ name: '整桌旧识别', calories: 3000 }],
      nutrition_analysis: { overall_score: 82, overall_rating: '良好', overall_comment: '第一句。完整保留第二句。' },
      recommendations: { daily_progress: { protein_consumed: 50, protein_target: 170, protein_gap: 120, calories_consumed: 1000, calories_target: 1850, calories_gap: 850, note: '午餐记录后的进度' } }
    }
  })
  assert.equal(page.data.meal.total_calories, '950')
  assert.equal(page.data.analysis.identified_foods.length, 2)
  assert.equal(page.data.analysis.identified_foods[0].weightText, '约 50g')
  assert.equal(page.data.analysis.identified_foods[0].color, 'red')
  assert.equal(page.data.analysis.identified_foods[1].color, 'green')
  assert.equal(page.data.analysis.identified_foods[1].protein, '—')
  assert.match(page.data.portionAssumption, /家庭共餐·个人份/)
  assert.match(page.data.estimateNote, /非整桌/)
  const grid = Object.fromEntries(page.data.nutrientGrid.map(item => [item.key, item]))
  assert.equal(grid.sodium.value, '900', 'meal total wins over sum 720')
  assert.equal(grid.fiber.value, '1.5')
  assert.equal(grid.fiber.partial, true)
  assert.equal(grid.vitamin_b12.value, '0.25', 'retain small micronutrient values')
  assert.equal(grid.vitamin_b12.unit, 'µg')
  assert.equal(grid.purine.value, '—')
  assert.equal(page.data.overallScoreText, '82', 'large daily protein gap must not lower meal score')
  assert.equal(page.data.analysis.nutrition_analysis.overall_comment, '第一句。完整保留第二句。')
  assert.equal(page.data.dailyProgress[0].gapText, '距目标 120 g')
  assert.equal(page.data.dailyProgress[0].consumed, '50', 'do not add unrecorded whey')
  assert.equal(page.data.dailyProgressNote, '午餐记录后的进度')
})

test('missing, null and zero are distinct across old meals, grid, score and progress', () => {
  const page = pageWith()
  page.applyMealData({})
  assert.equal(page.data.meal.total_calories, '—')
  assert.equal(page.data.meal.total_protein, '—')
  assert.equal(page.data.calorieRangeText, '—')
  assert.equal(page.data.overallScoreText, '—')
  assert.equal(page.data.nutrientGrid.length, 12)
  assert.ok(page.data.nutrientGrid.every(item => item.value === '—' && item.unit === ''))
  assert.ok(page.data.dailyProgress.every(item => item.consumed === '—' && item.target === '—' && !item.hasProgress))
  page.applyMealData({
    total_calories: 0, total_protein: 0, total_trans_fat: 0, total_sodium: null,
    food_items: [{ food_name: '旧食物', sodium: null, sugar: ' ' }, { sodium: null, sugar: false }],
    ai_analysis: { nutrition_analysis: { overall_score: 0 }, recommendations: { daily_progress: null } }
  })
  assert.equal(page.data.calorieRangeText, '0')
  assert.equal(page.data.meal.total_protein, '0')
  assert.equal(page.data.overallScoreText, '0')
  assert.equal(page.data.nutrientGrid[0].key, 'trans_fat', 'known values sort before unknowns')
  assert.equal(page.data.nutrientGrid[0].value, '0')
  assert.equal(page.data.nutrientGrid.find(item => item.key === 'sodium').value, '—')
  assert.equal(page.data.nutrientGrid.find(item => item.key === 'sugar').value, '—')
  assert.equal(page.data.analysis.identified_foods[0].weightText, '克重 —')
})

test('all micronutrients sum only known foods and preserve zero totals', () => {
  const page = pageWith()
  const keys = ['fiber', 'sugar', 'trans_fat', 'saturated_fat', 'vitamin_d', 'vitamin_b6', 'vitamin_b12', 'sodium', 'potassium', 'calcium', 'iron', 'purine']
  const food = Object.fromEntries(keys.map(key => [key, 1.2]))
  page.applyMealData({ food_items: [food, food] })
  assert.deepEqual(Array.from(page.data.nutrientGrid, item => item.key), keys)
  assert.ok(page.data.nutrientGrid.every(item => item.value === '2.4' && !item.partial))
  page.applyMealData({ ...Object.fromEntries(keys.map(key => [`total_${key}`, 0])), food_items: [food] })
  assert.ok(page.data.nutrientGrid.every(item => item.value === '0' && !item.partial))
})

test('legacy analysis remains complete and action priorities are stable', () => {
  const page = pageWith()
  page.applyMealData({
    food_items: [],
    analysis: {
      identified_foods: [{ name: '番茄炒蛋', weight_g: 200, calories: 210, notes: '少油' }],
      health_insights: { strengths: ['一', '二'], weaknesses: ['三'], risk_level: 'low', risk_factors: ['四'] },
      recommendations: {
        action_items: [{ action: '低', priority: 'low', rationale: '保留理由' }, { action: '高一', priority: 'high' }, { action: '高二', priority: '高' }, '普通'],
        next_meal_tips: [{ meal: '晚餐', suggestion: '保留完整提示' }],
        next_meal_recipes: [{ meal_name: '晚餐', dishes: [{ name: '清蒸鱼', ingredients: ['鱼'], cooking_steps: ['蒸熟'] }] }]
      }
    }
  })
  assert.equal(page.data.analysis.identified_foods[0].name, '番茄炒蛋')
  assert.equal(page.data.analysis.identified_foods[0].notes, '少油')
  assert.deepEqual(Array.from(page.data.analysis.recommendations.action_items, item => item.action), ['高一', '高二', '普通', '低'])
  assert.equal(page.data.analysis.recommendations.action_items[3].rationale, '保留理由')
  assert.equal(page.data.strengths.length, 2)
  assert.equal(page.data.weaknesses.length, 1)
  assert.equal(page.data.riskLevel, '低')
  assert.equal(page.data.riskFactors.length, 1)
  assert.equal(page.data.nextMealRecipes.length, 1)
  assert.equal(page.data.nextMealTips.length, 1)
  assert.equal(page.data.nextMealRecipes[0].dishes[0].cooking_steps[0].text, '蒸熟')
  const template = fs.readFileSync(path.join(__dirname, '../pages/nutrition-detail/nutrition-detail.wxml'), 'utf8')
  assert.doesNotMatch(template, /!nextMealRecipes.length && nextMealTips/)
  const dailySection = template.slice(template.indexOf('class="card daily-progress-card'), template.indexOf('<!-- 营养分析卡片 -->'))
  assert.match(dailySection, /analysis.recommendations.summary/, 'daily-gap prose belongs with daily progress')
  const recipeSection = template.slice(template.indexOf('<!-- 饮食建议卡片 -->'))
  assert.doesNotMatch(recipeSection, /analysis.recommendations.summary/)
  for (const label of ['本餐速览', '份量估算依据', '本餐结构评分', '识别的食物', '营养信息', '健康洞察', '行动清单', '营养分析', '全天进度', '未来三餐']) {
    assert.ok(template.includes(label), `${label} remains visible`)
  }
})

test('daily progress clamps bars but preserves over-target and unknown values', () => {
  const page = pageWith()
  page.applyMealData({ ai_analysis: { recommendations: { daily_progress: {
    protein_consumed: 180, protein_target: 170, protein_gap: -10,
    calories_consumed: 0, calories_target: 0, calories_gap: null
  } } } })
  assert.equal(page.data.dailyProgress[0].percent, 100)
  assert.equal(page.data.dailyProgress[0].consumed, '180')
  assert.equal(page.data.dailyProgress[0].gapText, '超出目标 10 g')
  assert.equal(page.data.dailyProgress[1].hasProgress, false)
  assert.equal(page.data.dailyProgress[1].consumed, '0')
  assert.equal(page.data.dailyProgress[1].gapText, '距目标 —')
})

test('reanalysis recipe titles normalize spaces and colons without losing day or complete dishes', () => {
  const page = pageWith()
  for (const separator of ['：', ': ', ' ']) {
    const recipe = page.normalizeMealRecipe({
      meal_name: `次日午餐${separator}香煎鸡胸糙米饭`, timing: '次日 12:00',
      dishes: [{ name: '香煎鸡胸', ingredients: ['鸡胸', '油'], cooking_steps: ['准备。', '煎熟。'] }]
    }, 1)
    assert.equal(recipe.menu_title, '香煎鸡胸糙米饭')
    assert.equal(recipe.meal_label, '午餐')
    assert.equal(recipe.day_label, '次日')
    assert.equal(recipe.meal_theme, 'lunch')
    assert.equal(recipe.dishes[0].ingredients.length, 2)
    assert.equal(recipe.dishes[0].cooking_steps.length, 2)
  }
  const dinner = page.normalizeMealRecipe({ meal_name: '今日晚餐 清蒸鲈鱼配蔬果' })
  assert.equal(dinner.menu_title, '清蒸鲈鱼配蔬果')
  assert.equal(dinner.day_label, '今日')
  assert.equal(dinner.meal_label, '晚餐')
  assert.equal(page.normalizeMealRecipe({ meal_name: '午餐肉炒饭', meal_type: 'dinner' }).menu_title, '午餐肉炒饭')
  assert.equal(page.normalizeMealRecipe({ meal_name: '午餐肉炒饭', meal_type: 'dinner' }).meal_theme, 'dinner')
})

test('pull refresh reloads detail and always ends the native spinner, keeping old content on failure', async () => {
  let definition
  const calls = []
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../pages/nutrition-detail/nutrition-detail.js'), 'utf8'), {
    Page: value => { definition = value }, require: () => ({}),
    wx: { stopPullDownRefresh: () => calls.push('stop'), showToast: options => calls.push(options.title) }
  })
  const page = Object.assign(definition, { _isActive: true, data: { meal: { id: 'kept' } },
    loadMealDetail: async options => { assert.equal(options.force, true); assert.equal(options.silent, true); return false } })
  await page.onPullDownRefresh()
  assert.deepEqual(calls, ['刷新失败，请稍后重试', 'stop'])
  assert.equal(page.data.meal.id, 'kept')
  calls.length = 0
  page.loadMealDetail = async () => true
  await page.onPullDownRefresh()
  assert.deepEqual(calls, ['stop'])
})

function recipeMeal(status = 'completed') {
  return {
    analysis_status: 'completed', recommendation_status: 'completed', recipes_status: status,
    ai_analysis: { recommendations: {
      next_meal_tips: [{ meal: '今日晚餐', suggestion: '【详版摘要·非独立菜单】清蒸鱼' }],
      next_meal_recipes: [{ meal_name: '今日晚餐 清蒸鱼', dishes: [
        { name: '清蒸鱼', ingredients: ['鱼180g', '姜10g'], cooking_steps: ['备料', '蒸熟'] }
      ] }]
    } }
  }
}

test('recipes status controls readiness independently of completed brief recommendations', () => {
  const page = pageWith()
  page.scheduleRecommendationPoll = () => {}
  page.applyMealData(recipeMeal('processing'))
  assert.equal(page.data.recommendationStatus, 'completed')
  assert.equal(page.data.recipesStatus, 'processing')
  assert.equal(page.data.recommendationPolling, true)
  assert.equal(page.data.hasReadyRecipes, false)
  assert.equal(page.data.posterGenerationBlocked, true)
  assert.equal(page.data.nextMealTips.length, 1)
  page.applyMealData(recipeMeal())
  assert.equal(page.data.hasReadyRecipes, true)
  assert.equal(page.data.recommendationPolling, false)
  assert.equal(page.data.posterGenerationBlocked, false)
  assert.equal(page.data.showBriefTips, false)
  assert.equal(page.data.tipsAreRecipeSummary, true)
  page.toggleBriefTips()
  assert.equal(page.data.showBriefTips, true)
  assert.equal(page.data.nextMealRecipes[0].dishes[0].ingredients.length, 2)
  assert.equal(page.data.nextMealRecipes[0].dishes[0].cooking_steps.length, 2)
})

test('legacy menus retain distinct original tips and missing recipe status falls back', () => {
  const page = pageWith()
  const meal = recipeMeal()
  delete meal.recipes_status
  meal.ai_analysis.recommendations.next_meal_tips[0].suggestion = '原分析鸡胸肉菜单'
  page.applyMealData(meal)
  assert.equal(page.data.recipesStatus, 'completed')
  assert.equal(page.data.hasReadyRecipes, true)
  assert.equal(page.data.tipsAreRecipeSummary, false)
  assert.equal(page.data.nextMealTips[0].suggestion, '原分析鸡胸肉菜单')
  assert.equal(page.resolveRecipesStatus({ recipes_status: null, recommendation_status: 'PROCESSING' }), 'processing')
})

test('new status endpoint processing keeps polling even if recommendation status completed', async () => {
  const page = pageWith({ getMealAnalysisStatus: async () => ({ recommendation_status: 'completed', recipes_status: 'processing' }) })
  page.data.recommendationStatus = 'completed'
  page.loadMealDetail = () => assert.fail('Must not refresh as completed before recipes finish')
  let scheduled = 0
  page.scheduleRecommendationPoll = () => scheduled++
  await page.pollRecommendationStatus()
  assert.equal(page.data.recipesStatus, 'processing')
  assert.equal(page.data.recommendationStatus, 'completed')
  assert.equal(scheduled, 1)
})

test('completed recipes status refreshes detail, including new nutrients and daily snapshot', async () => {
  const meal = recipeMeal()
  // Representative response values; synthetic identity and menu only.
  Object.assign(meal, { total_sodium: 1175, total_sugar: 11, total_fiber: 5,
    total_saturated_fat: 10.8, total_trans_fat: 0, total_potassium: 880,
    total_calcium: 220, total_iron: 5.7, total_vitamin_d: 0.8,
    total_vitamin_b6: 0.6, total_vitamin_b12: 2.1, total_purine: 225 })
  meal.ai_analysis.nutrition_analysis = { overall_score: 62 }
  meal.ai_analysis.recommendations.daily_progress = {
    calories_consumed: 845, calories_target: 1850, calories_gap: 1005,
    protein_consumed: 41.5, protein_target: 170, protein_gap: 128.5,
    note: 'UTC+8 分析时快照；未入库乳清另计'
  }
  let requests = 0
  const page = pageWith({
    getMealAnalysisStatus: async () => ({ recommendation_status: 'completed', recipes_status: 'completed' }),
    getMealDetail: async () => { requests++; return meal }
  })
  page.scheduleRecommendationPoll = () => assert.fail('No poll after completed detail')
  await page.pollRecommendationStatus()
  assert.equal(requests, 1)
  assert.equal(page.data.recipesStatus, 'completed')
  assert.ok(page.data.nutrientGrid.every(item => item.hasValue))
  assert.equal(page.data.nutrientGrid.find(item => item.key === 'trans_fat').value, '0')
  assert.equal(page.data.dailyProgress[0].consumed, '41.5')
  assert.equal(page.data.dailyProgress[0].target, '170')
  assert.equal(page.data.dailyProgress[0].gapText, '距目标 128.5 g')
  assert.equal(page.data.dailyProgress[1].gapText, '距目标 1005 kcal')
  assert.equal(page.data.overallScoreText, '62')
  assert.match(page.data.dailyProgressNote, /未入库乳清另计/)
})

test('status completion with a lagging pending detail schedules another poll', async () => {
  const page = pageWith({
    getMealAnalysisStatus: async () => ({ recipes_status: 'completed' }),
    getMealDetail: async () => recipeMeal('processing')
  })
  let scheduled = 0
  page.scheduleRecommendationPoll = () => scheduled++
  await page.pollRecommendationStatus()
  assert.equal(page.data.recipesStatus, 'processing')
  assert.equal(scheduled, 1)
})

test('recipe failure stops polling; retry requests recommendations only and preserves brief phase', async () => {
  const calls = []
  const page = pageWith({
    getMealAnalysisStatus: async () => ({ recommendation_status: 'completed', recipes_status: 'failed', analysis_error: '菜谱生成失败' }),
    requestMealRecommendations: async (...args) => calls.push(args)
  })
  page.scheduleRecommendationPoll = () => calls.push('poll')
  await page.pollRecommendationStatus()
  assert.equal(page.data.recipesStatus, 'failed')
  assert.equal(page.data.recommendationStatus, 'completed')
  assert.equal(page.data.analysisError, '菜谱生成失败')
  assert.equal(calls.length, 0)
  await page.retryRecommendations()
  assert.deepEqual(calls[0], ['test-meal', false])
  assert.equal(calls[1], 'poll')
  assert.equal(page.data.recipesStatus, 'processing')
  assert.equal(page.data.recommendationStatus, 'completed')
})

test('recipe polling ignores hidden-page response and timeout resumes through fresh detail', async () => {
  let resolve
  const page = pageWith({ getMealAnalysisStatus: () => new Promise(r => { resolve = r }) })
  page.scheduleRecommendationPoll = () => assert.fail('Do not poll hidden page')
  const pending = page.pollRecommendationStatus()
  page.onHide()
  resolve({ recipes_status: 'completed' })
  await pending
  assert.equal(page.data.recipesStatus, 'processing')
  assert.equal(page.data.recommendationPolling, false)
  page._isVisible = true
  page._recommendationPollStartedAt = Date.now() - 91000
  await page.pollRecommendationStatus()
  assert.equal(page.data.recommendationTimedOut, true)
  page.data.meal = { id: 'test-meal' }
  page.loadMealDetail = options => {
    assert.equal(options.force, true)
    assert.equal(options.silent, true)
    page.applyMealData(recipeMeal())
  }
  page.onShow()
  assert.equal(page.data.recipesStatus, 'completed')
  assert.equal(page.data.recommendationTimedOut, false)
})

test('brief recommendations becoming ready refreshes tips without ending recipe polling', async () => {
  const meal = recipeMeal('processing')
  meal.ai_analysis.recommendations.next_meal_recipes = []
  let details = 0
  const page = pageWith({
    getMealAnalysisStatus: async () => ({ recommendation_status: 'completed', recipes_status: 'processing' }),
    getMealDetail: async () => { details++; return meal }
  })
  let scheduled = 0
  page.scheduleRecommendationPoll = () => scheduled++
  await page.pollRecommendationStatus()
  assert.equal(details, 1)
  assert.equal(page.data.recommendationStatus, 'completed')
  assert.equal(page.data.recipesStatus, 'processing')
  assert.equal(page.data.nextMealTips.length, 1)
  assert.equal(page.data.hasReadyRecipes, false)
  assert.equal(scheduled, 1)
})

test('manual refresh after timeout renews polling budget, ordinary detail refresh does not', () => {
  const page = pageWith()
  page.scheduleRecommendationPoll = () => {}
  const expiredStart = Date.now() - 91000
  page._recommendationPollStartedAt = expiredStart
  page.data.recommendationTimedOut = true
  page.applyMealData(recipeMeal('processing'))
  assert.ok(page._recommendationPollStartedAt > expiredStart + 90000)
  assert.equal(page.data.recommendationTimedOut, false)
  const activeStart = Date.now() - 10000
  page._recommendationPollStartedAt = activeStart
  page.applyMealData(recipeMeal('processing'))
  assert.equal(page._recommendationPollStartedAt, activeStart)
})

test('hidden, overdue and failed recognition never start recipe generation', async () => {
  let resolve
  const page = pageWith({ getMealAnalysisStatus: () => new Promise(done => { resolve = done }) })
  page.applyMealData({ id: 'test-meal', analysis_status: 'processing', recommendation_status: 'pending' })
  assert.equal(page.data.recipesStatus, '')
  const pending = page.pollCoreStatus()
  page.onHide()
  resolve({ analysis_status: 'completed' })
  await pending
  assert.equal(page.data.analysisStatus, 'processing')
  assert.equal(page._coreTimer, null)
  page._isVisible = true
  page._coreStarted = Date.now() - 181000
  page.scheduleCorePoll()
  assert.equal(page.data.coreTimedOut, true)
  page.applyMealData({ id: 'test-meal', analysis_status: 'processing' })
  assert.equal(page.data.coreTimedOut, false)
  const failed = page.pollCoreStatus()
  resolve({ analysis_status: 'failed' })
  await failed
  assert.equal(page.data.analysisStatus, 'failed')
  assert.equal(page._coreTimer, null)
  assert.equal(page.data.recommendationPolling, false)
  page.onUnload()
})
