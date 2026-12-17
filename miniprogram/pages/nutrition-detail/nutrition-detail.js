const { updateView } = require('../../utils/view-state.js')
const { originalMedia } = require('../../utils/api-route.js')
const { getAuthSession, isAuthSessionValid } = require('../../utils/auth.js')
const {
  getMealDetail,
  getMealAnalysisStatus,
  requestMealRecommendations,
  deleteMeal,
  generateMealPoster,
  resolveApiUrl,
  clearCache
} = require('../../utils/request.js')
const dateUtil = require('../../utils/date.js') || {}
const parseSafeDate = typeof dateUtil.parseSafeDate === 'function'
  ? dateUtil.parseSafeDate
  : (value) => {
      if (!value) return null
      if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
      const str = String(value).trim()
      if (!str) return null
      if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
        const [y, m, d] = str.split('-').map(Number)
        return new Date(y, m - 1, d)
      }
      const parsed = new Date(str.replace(' ', 'T'))
      return Number.isNaN(parsed.getTime()) ? null : parsed
    }

function vibrateLight() {
  try { wx.vibrateShort({ type: 'light' }) } catch { /* 旧基础库可能不支持 */ }
}

function hasAnalysis(meal) {
  return Boolean(meal.ai_analysis || meal.analysis || meal.nutrition_analysis ||
    meal.identified_foods?.length || meal.food_items?.length)
}

const CORE_TIMEOUT = 180000
const RECOMMENDATION_POLL_INTERVAL = 2000
const RECOMMENDATION_POLL_TIMEOUT = 90000

const MEAL_TYPE_LABELS = {
  breakfast: '早餐',
  lunch: '午餐',
  dinner: '晚餐',
  snack: '加餐'
}

function isSnackType(type) {
  return type === MEAL_TYPE_LABELS.snack || String(type || '').trim().toLowerCase() === 'snack'
}

function detailDefaults() {
  return {
    loading: true,
    loadError: '',
    mealId: '',
    meal: null,
    openingCard: null,
    localPhoto: '',
    heroImage: '',
    heroLoaded: false,
    uploadState: '',
    uploadProgress: 0,
    uploadError: '',
    preview: null,
    previewFoodList: [],
    analysisElapsedText: '',
    coreTimedOut: false,
    imageLoadFailed: false,
    analysis: null,
    nutritionAnalysis: null,
    mealTypeLabel: '',
    mealTimeFormatted: '',
    calorieRangeText: '',
    overallConclusion: '',
    confidenceLabel: '未提供',
    confidenceClass: 'confidence-unknown',
    portionAssumption: '',
    estimateNote: '',
    nutrientGrid: [],
    dailyProgress: [],
    dailyProgressNote: '',
    overallScoreText: '—',
    overallRatingText: '未评级',
    riskLevel: '',
    uncertaintyNotes: [],
    strengths: [],
    weaknesses: [],
    riskFactors: [],
    nextMealRecipes: [],
    recipeTabs: [],
    activeRecipe: null,
    nextMealTips: [],
    activeRecipeIndex: 0,
    analysisStatus: 'completed',
    recommendationStatus: '',
    recipesStatus: '',
    hasReadyRecipes: false,
    showBriefTips: false,
    tipsAreRecipeSummary: false,
    analysisError: '',
    showRecommendationSection: false,
    hasRecommendationContent: false,
    recommendationPolling: false,
    recommendationTimedOut: false,
    retryingRecommendations: false,
    posterGenerationBlocked: true,
    ratingBadgeColor: '#64748B',
    ratingScoreColor: '#64748B',
    carbsRatingClass: 'rating-neutral',
    proteinRatingClass: 'rating-neutral',
    fatRatingClass: 'rating-neutral',
    generatingPoster: false,
    savingPoster: false,
    showPosterPreview: false,
    posterUrl: '',
    posterDisplayUrl: '',
    posterRenderKey: '',
    posterImageLoading: false,
    posterImageError: '',
    posterLayoutVersion: '',
    posterAriaLabel: '营养分享海报',
    posterGenerated: false,
    posterError: '',
    posterWaitingHidden: false
  }
}

Page({
  data: detailDefaults(),

  onLoad(options) {
    this._isActive = true
    const session = getAuthSession()
    this._detailLogin = isAuthSessionValid(session) ? session.loginAt : null
    this._isVisible = true
    this._mealMediaUnavailable = false
    this._posterRefreshed = false
    const app = getApp()
    const opening = app.globalData.openingMeal
    delete app.globalData.openingMeal
    if (opening?.optimistic && opening.tempId === options.tempId && this.sameSession(opening, session)) {
      this.bindOptimisticUpload(opening)
      return
    }
    const mealId = this.mealId = options.mealId || ''
    if (!mealId) {
      this.setData({ loading: false, loadError: '没有找到这条饮食记录' })
      return
    }

    wx.removeStorageSync(`mealPoster:${mealId}`)

    this._mealMediaUnavailable = Boolean(app.globalData.unavailableMealImages?.[String(mealId)])
    const record = opening?.meal || opening?.row
    const current = record && String(record.id || record.meal_id) === String(mealId) && this.sameSession(opening, session)
    const fromSnackCard = isSnackType(current && opening.row ? opening.row.meal_type_label : options.mealType)
    if (fromSnackCard) wx.setNavigationBarTitle({ title: '加餐详情' })
    this.setData({
      mealId,
      ...(fromSnackCard ? { mealTypeLabel: MEAL_TYPE_LABELS.snack } : {}),
      ...(current && opening.row ? { openingCard: opening.row } : {}),
      ...(current && opening.localPhoto ? { localPhoto: opening.localPhoto } : {})
    })
    if (current && opening.meal) {
      this._legacyUpload = opening.legacyUpload
      this._analysisTiming = opening.timing
      this._uploadChannel = {
        channel: this.getOpenerEventChannel?.(), loginAt: opening.loginAt, day: opening.day
      }
      this.applyMealData(opening.meal)
      // 重复照片可能直接返回已有结果。计时结束于收到上传响应，不计页面跳转耗时。
      if (this._analysisTiming && this.data.analysisStatus !== 'processing') {
        this._analysisTiming.finished = this._analysisTiming.saved
        this._analysisTiming.failed = this.data.analysisStatus === 'failed'
      }
      if (this.data.analysisStatus === 'completed' && !hasAnalysis(opening.meal)) this.loadMealDetail({ silent: true })
    } else {
      this.loadMealDetail({ opening: current && opening.read ? opening : null })
    }
  },

  bindOptimisticUpload(opening) {
    const { controller, localPhoto, mealTime, notes, mealType, loginAt, day } = opening
    this._uploadController = controller
    this._uploadChannel = { channel: this.getOpenerEventChannel?.(), loginAt, day }
    this._analysisTiming = controller.timing
    if (isSnackType(mealType)) wx.setNavigationBarTitle({ title: '加餐详情' })
    this.setData({
      loading: false, localPhoto, heroImage: localPhoto,
      meal: { meal_type: mealType, notes, meal_time: mealTime instanceof Date ? mealTime.getTime() : mealTime },
      mealTypeLabel: MEAL_TYPE_LABELS[mealType] || '餐食', mealTimeFormatted: this.formatMealTime(mealTime),
      uploadState: 'compressing', uploadProgress: 8, analysisStatus: 'processing'
    })
    this._unsubscribeUpload = controller.subscribe(state => {
      if (!this.hasCurrentLogin(true) || this._uploadController !== controller) return
      this._analysisTiming = state.timing
      const { uploadState, uploadProgress, uploadError = '', meal } = state
      if (uploadState !== 'saved') {
        updateView(this, { uploadState, uploadProgress, uploadError })
        if (uploadState === 'upload_error') this.stopElapsedTimer()
        else if (this._isVisible) this.startElapsedTimer()
        return
      }
      this._uploadController = null
      this._unsubscribeUpload?.()
      this._unsubscribeUpload = null
      this.mealId = meal.id
      this.setData({ mealId: meal.id, uploadState, uploadProgress, uploadError })
      if (this._isVisible) vibrateLight()
      this.applyMealData(meal)
      if (this._analysisTiming && this.data.analysisStatus !== 'processing') {
        this._analysisTiming.finished = this._analysisTiming.saved
      }
      if (this.data.analysisStatus === 'completed' && !hasAnalysis(meal)) this.loadMealDetail({ silent: true })
    })
    // 上传可能在详情初始化前已结束，订阅会立即重放最后状态。
    if (!this._uploadController) {
      this._unsubscribeUpload?.()
      this._unsubscribeUpload = null
    }
  },

  retryUpload() {
    if (!this.hasCurrentLogin(true) || this.data.uploadState !== 'upload_error') return
    this._elapsedStartedAt = 0
    this._uploadController?.retry()
  },

  sameSession(entry, session = getAuthSession()) {
    return entry.day === dateUtil.formatLocalDate() && entry.loginAt === session?.loginAt && isAuthSessionValid(session)
  },

  // 分享入口可能在静默登录完成前打开。绑定首次有效登录后，切换账号必须重新进入。
  hasCurrentLogin(requireLogin = false) {
    if (!this._isActive) return false
    if (this._detailLogin === undefined) return true
    const session = getAuthSession()
    if (isAuthSessionValid(session)) {
      if (this._detailLogin === null) this._detailLogin = session.loginAt
      if (this._detailLogin === session.loginAt) return true
    } else if (this._detailLogin === null && !requireLogin) {
      return true
    }
    this.releaseDetail()
    this.setData({ ...detailDefaults(), loading: false, loadError: '登录状态已变化，请返回饮食页重新查看' })
    return false
  },

  onShow() {
    if (!this.hasCurrentLogin()) return
    this._isVisible = true
    if (this.data.analysisStatus === 'processing') {
      if (this._uploadController) {
        if (this.data.uploadState !== 'upload_error') this.startElapsedTimer()
        return
      }
      this.scheduleCorePoll(0)
      return
    }
    if (this.data.meal && this.data.recommendationTimedOut) {
      this.loadMealDetail({ force: true, silent: true })
      return
    }
    if (['pending', 'processing'].includes(this.data.recipesStatus) && !this.data.recommendationTimedOut) {
      this.startRecommendationPolling()
    }
  },

  onHide() {
    this._isVisible = false
    this.stopCorePoll()
    this.clearRecommendationPolling()
  },

  async onPullDownRefresh() {
    if (!this.hasCurrentLogin() || this._uploadController) return wx.stopPullDownRefresh()
    this._mealMediaUnavailable = false
    if (this.data.imageLoadFailed) {
      this.setData({ imageLoadFailed: false })
    }
    if (typeof getApp === 'function') {
      const app = getApp()
      if (app && app.globalData && app.globalData.unavailableMealImages) {
        delete app.globalData.unavailableMealImages[String(this.data.mealId)]
      }
    }
    try {
      const refreshed = await this.loadMealDetail({ force: true, silent: true })
      if (this._isActive && refreshed === false) {
        wx.showToast({ title: '刷新失败，请稍后重试', icon: 'none' })
      }
    } finally {
      wx.stopPullDownRefresh()
    }
  },

  onUnload() {
    this.releaseDetail()
  },

  releaseDetail() {
    this._unsubscribeUpload?.()
    this._unsubscribeUpload = null
    this._uploadController = null
    this.mealId = ''
    this.data.currentAiModel = ''
    this.data.recommendationPolling = false
    clearTimeout(this._heroFadeTimer)
    this._analysisTiming = null
    this._posterRefreshed = false
    this._isActive = false
    this._isVisible = false
    this._uploadChannel = null
    this.stopCorePoll()
    this.clearRecommendationPolling()
  },

  loadMealDetail(options = {}) {
    if (!this.hasCurrentLogin()) return Promise.resolve(false)
    if (this._detailPromise) return this._detailPromise

    const detailPromise = this.performLoadMealDetail(options).finally(() => {
      if (this._detailPromise === detailPromise) this._detailPromise = null
    })
    this._detailPromise = detailPromise
    return detailPromise
  },

  async performLoadMealDetail({ force = false, silent = false, opening = null, recommendationOnly = null } = {}) {
    const showLoading = !silent && !this.data.meal
    if (showLoading) updateView(this, { loading: true, loadError: '' })
    if (force) clearCache(`/api/v1/nutrition/meals/${this.data.mealId}`)
    const requestedMealId = this.data.mealId
    const detailRevision = (this._detailRequestSeq = (this._detailRequestSeq || 0) + 1)

    try {
      const prepared = opening && await opening.read
      if (prepared && !this.hasCurrentLogin(true)) return false
      const reuse = prepared && this.sameSession(opening) &&
        opening.generation === require('../../utils/meal-images.js').version()
      if (reuse && prepared.error) throw prepared.error
      const meal = reuse ? prepared.meal : await getMealDetail(requestedMealId, force)
      if (!this._isActive || detailRevision !== this._detailRequestSeq || this.data.mealId !== requestedMealId) {
        return false
      }
      if (reuse && String(meal?.id) !== String(this.data.mealId)) throw new Error('记录已更新，请重新加载')
      const incomingState = this.normalizeGenerationStatus(meal?.analysis_status)
      if (!force && this.data.analysisStatus === 'completed' && ['pending', 'processing'].includes(incomingState)) {
        return true
      }
      if (recommendationOnly) {
        if (!recommendationOnly() || !this.hasCurrentLogin(true) ||
            (meal?.id && String(meal.id) !== String(this.data.mealId))) return false
        this.patchRecommendations(meal)
        return true
      }
      return this.applyMealData(meal) !== false
    } catch (error) {
      console.error('加载餐食详情失败:', error)
      if (!this.hasCurrentLogin()) return false
      if (showLoading || !this.data.meal) {
        this.setData({
          loading: false,
          loadError: error.message || '网络开了小差，请稍后重试'
        })
      }
      return false
    }
  },

  toggleSnackNote() {
    const training = this.data.meal?.snack?.training
    if (training) this.setData({ 'meal.snack.training.expanded': !training.expanded })
  },

  applyMealData(meal = {}) {
    if (!this.hasCurrentLogin(true)) return false
    // 保留逻辑层兼容字段，不把未展示的模型名发送至视图层。
    this.data.currentAiModel = meal.current_ai_model || ''
    const state = this.normalizeGenerationStatus(meal.analysis_status)
    const waiting = ['pending', 'processing'].includes(state)
    if (this.data.analysisStatus === 'processing' && !waiting) {
      if (this.data.uploadState === 'saved') {
        meal = {
          ...meal, meal_type: meal.meal_type || this.data.meal?.meal_type,
          meal_time: meal.meal_time || this.data.meal?.meal_time,
          notes: meal.notes ?? this.data.meal?.notes
        }
      }
      this.markAnalysisFinished(meal)
    }
    if (!waiting) this.stopElapsedTimer()
    // 旧详情缺少餐次时沿用已校验的卡片或同一条记录的餐次。照片和分析字段不参与分流。
    const isSnack = isSnackType(meal.meal_type || meal.meal_type_label || this.data.mealTypeLabel)
    if (isSnack !== (this.data.mealTypeLabel === MEAL_TYPE_LABELS.snack)) {
      wx.setNavigationBarTitle({ title: isSnack ? '加餐详情' : '饮食详情' })
    }
    if (isSnack && !waiting && state !== 'failed') {
      const snack = require('./snack-detail.js').buildSnackDetail(meal, this.data.localPhoto)
      this.clearRecommendationPolling()
      updateView(this, {
        ...detailDefaults(), mealId: this.data.mealId, loading: false,
        localPhoto: this.data.localPhoto, imageLoadFailed: Boolean(this._mealMediaUnavailable),
        meal: { id: meal.id, snack, photo_path: resolveApiUrl(meal.thumbnail_path || meal.photo_path) },
        mealTypeLabel: MEAL_TYPE_LABELS.snack,
        mealTimeFormatted: this.formatMealTime(meal.meal_time) || this.data.openingCard?.meal_time_formatted || this.data.mealTimeFormatted
      })
      return
    }
    if (waiting || state === 'failed') {
      this.clearRecommendationPolling()
      updateView(this, {
        meal: {
          id: meal.id || this.data.mealId, photo_path: resolveApiUrl((isSnack && meal.thumbnail_path) || meal.photo_path),
          meal_type: meal.meal_type, meal_time: meal.meal_time, notes: meal.notes || '',
          ...(waiting && this.data.preview ? this.macroFields(this.data.meal) : {})
        },
        ...this.heroFields(meal.photo_path),
        mealTypeLabel: isSnack ? MEAL_TYPE_LABELS.snack : MEAL_TYPE_LABELS[meal.meal_type] || '餐食',
        mealTimeFormatted: this.formatMealTime(meal.meal_time),
        openingCard: null, loading: false, loadError: '',
        analysisStatus: waiting ? 'processing' : 'failed',
        preview: waiting ? this.data.preview : null,
        previewFoodList: waiting ? this.data.previewFoodList : [],
        ...(!waiting ? { analysisElapsedText: '' } : {}),
        coreTimedOut: false, recipesStatus: '', posterGenerationBlocked: true
      })
      if (waiting) {
        if (meal.preview) this.applyVisionPreview(meal.preview)
        this.scheduleCorePoll(this._legacyUpload ? 300 : 0)
      }
      return
    }
    // 超时后的主动刷新/返回页面重新给一轮等待窗口；正常轮询刷新不续期。
    if (this.data.recommendationTimedOut) this.clearRecommendationPolling()

    const rawAnalysis = meal.ai_analysis || meal.analysis || {}
    const nutritionAnalysis = rawAnalysis.nutrition_analysis || meal.nutrition_analysis || null
    const nutritionSummary = rawAnalysis.nutrition_summary || {}
    const quality = rawAnalysis.analysis_quality || meal.analysis_quality || {}
    const insights = rawAnalysis.health_insights || meal.health_insights || {}
    const identifiedFoods = Array.isArray(rawAnalysis.identified_foods)
      ? rawAnalysis.identified_foods
      : (Array.isArray(meal.identified_foods) ? meal.identified_foods : [])
    // 后端已折算个人份，前端只展示，不再按人数或比例缩放。
    const foodSource = Array.isArray(meal.food_items) && meal.food_items.length
      ? meal.food_items : identifiedFoods
    const validFoods = foodSource.filter(item => item && typeof item === 'object')
    const { fields, brief } = this.recommendationFields(meal)
    // 只把模板实际使用的字段传入视图层，避免把完整模型响应和菜谱数组
    // 重复序列化到 meal、analysis 与 nextMealRecipes 三份数据中。
    const analysis = {
      nutrition_analysis: nutritionAnalysis,
      identified_foods: validFoods.map(item => this.normalizeFoodItem(item)),
      recommendations: brief
    }
    const confidence = this.formatConfidence(quality.overall_confidence)
    const strengths = Array.isArray(insights.strengths) ? insights.strengths : []
    const weaknesses = Array.isArray(insights.weaknesses) ? insights.weaknesses : []
    const uncertaintyNotesSource = meal.uncertainty_notes || insights.uncertainty_notes || quality.uncertainty_notes
    const uncertaintyNotes = Array.isArray(uncertaintyNotesSource) ? uncertaintyNotesSource : []
    const analysisStatus = String(meal.analysis_status || 'completed').toLowerCase()
    const photoPath = resolveApiUrl(meal.photo_path)
    const imageLoadFailed = Boolean(this._mealMediaUnavailable)
    const posterUrl = resolveApiUrl(meal.poster_url)
    const posterLayoutVersion = meal.poster_layout_version || meal.layout_version || ''
    const posterVerifiedMetrics = meal.verified_metrics || null
    const calorieSource = {
      calorie_range_low: meal.calorie_range_low ?? rawAnalysis.calorie_range_low ?? nutritionSummary.calorie_range_low,
      calorie_range_high: meal.calorie_range_high ?? rawAnalysis.calorie_range_high ?? nutritionSummary.calorie_range_high
    }

    updateView(this, {
      meal: {
        id: meal.id,
        meal_type: meal.meal_type,
        meal_time: meal.meal_time,
        notes: meal.notes || '',
        ...this.macroFields(meal),
        photo_path: photoPath,
        thumbnail_path: resolveApiUrl(meal.thumbnail_path)
      },
      imageLoadFailed,
      ...this.heroFields(photoPath),
      // 已显示的小图保留至原图真正绘制，避免详情响应到达时闪空。
      openingCard: photoPath && !imageLoadFailed && !this.data.localPhoto && this.data.openingCard?.thumbnail_path
        ? this.data.openingCard : null,
      preview: null, previewFoodList: [], analysisElapsedText: '', coreTimedOut: false,
      analysis,
      nutritionAnalysis: nutritionAnalysis ? {
        overall_score: nutritionAnalysis.overall_score ?? null,
        overall_comment: nutritionAnalysis.overall_comment || ''
      } : null,
      mealTypeLabel: MEAL_TYPE_LABELS[meal.meal_type] || meal.meal_type || '餐食',
      mealTimeFormatted: this.formatMealTime(meal.meal_time),
      calorieRangeText: this.formatCalorieRange(calorieSource, meal.total_calories),
      overallConclusion: this.formatOverallConclusion(
        meal.overall_conclusion || nutritionAnalysis?.overall_comment,
        rawAnalysis.overall_conclusion
      ),
      confidenceLabel: confidence.label,
      confidenceClass: confidence.className,
      portionAssumption: String(quality.portion_assumption || ''),
      estimateNote: String(nutritionSummary.estimate_note || ''),
      nutrientGrid: this.buildNutrientGrid(meal, validFoods),
      overallScoreText: this.formatNutrient(nutritionAnalysis?.overall_score, 0),
      overallRatingText: nutritionAnalysis?.overall_rating || '未评级',
      riskLevel: ({ low: '低', medium: '中', high: '高' })[insights.risk_level] || insights.risk_level || '',
      uncertaintyNotes,
      strengths,
      weaknesses,
      riskFactors: Array.isArray(insights.risk_factors) ? insights.risk_factors : [],
      analysisStatus,
      ...fields,
      ratingBadgeColor: this.getRatingColor(nutritionAnalysis?.overall_rating),
      ratingScoreColor: this.getRatingColor(nutritionAnalysis?.overall_rating),
      carbsRatingClass: this.getNutritionRatingClass(nutritionAnalysis?.carbs_analysis?.rating),
      proteinRatingClass: this.getNutritionRatingClass(nutritionAnalysis?.protein_analysis?.rating),
      fatRatingClass: this.getNutritionRatingClass(nutritionAnalysis?.fat_analysis?.rating),
      posterUrl,
      posterDisplayUrl: '',
      posterRenderKey: '',
      posterImageLoading: false,
      posterImageError: '',
      posterLayoutVersion,
      posterAriaLabel: this.formatPosterAriaLabel(posterVerifiedMetrics),
      posterGenerated: false,
      posterError: '',
      loading: false,
      loadError: ''
    }, () => this.syncRecommendationPolling(fields.recipesStatus))
  },

  recommendationFields(meal, preserveSelection = false) {
    const rawAnalysis = meal.ai_analysis || meal.analysis || {}
    const recommendationCandidate = rawAnalysis.recommendations || meal.recommendations
    const rawRecommendations = recommendationCandidate && typeof recommendationCandidate === 'object' && !Array.isArray(recommendationCandidate)
      ? recommendationCandidate : {}
    const previous = preserveSelection ? this.data.analysis?.recommendations : null
    const recipeSource = rawRecommendations.next_meal_recipes ?? rawAnalysis.next_meal_recipes ?? meal.next_meal_recipes
    const tipSource = rawRecommendations.next_meal_tips ?? rawAnalysis.next_meal_tips ?? meal.next_meal_tips
    const actionItems = rawRecommendations.action_items == null && previous
      ? previous.action_items || [] : this.normalizeActionItems(rawRecommendations.action_items)
    const recommendations = {
      ...rawRecommendations,
      summary: rawRecommendations.summary ?? meal.recommendation_summary ?? previous?.summary ?? '',
      hydration_reminder: rawRecommendations.hydration_reminder ?? previous?.hydration_reminder ?? '',
      action_items: actionItems,
      next_meal_recipes: Array.isArray(recipeSource) ? recipeSource : [],
      next_meal_tips: Array.isArray(tipSource) ? tipSource : []
    }
    const recommendationView = this.processNextMealRecipes(recommendations)
    if (preserveSelection && recipeSource == null) recommendationView.nextMealRecipes = this.data.nextMealRecipes
    if (preserveSelection && tipSource == null) recommendationView.nextMealTips = this.data.nextMealTips
    const hasRecommendationContent = Boolean(
      recommendations.summary
      || recommendations.action_items.length
      || recommendationView.nextMealRecipes.length
      || recommendationView.nextMealTips.length
      || recommendations.hydration_reminder
    )
    const recommendationStatus = this.normalizeGenerationStatus(meal.recommendation_status)
    const recipesStatus = this.resolveRecipesStatus(meal,
      recommendationView.nextMealRecipes.length ? 'completed' : '')
    const hasReadyRecipes = recipesStatus === 'completed' && recommendationView.nextMealRecipes.length > 0
    // 逻辑层保留完整菜单，只发送标签与当前菜谱。
    const recipes = recommendationView.nextMealRecipes
    this.data.nextMealRecipes = recipes
    const activeRecipeIndex = preserveSelection && (recipes[this.data.activeRecipeIndex] || !recipes.length)
      ? this.data.activeRecipeIndex : 0
    const brief = {
      summary: recommendations.summary,
      action_items: recommendations.action_items,
      hydration_reminder: recommendations.hydration_reminder || ''
    }
    const fields = {
      recipeTabs: recipes.map(({ meal_theme, meal_icon, meal_label, day_label, total_calories }) =>
        ({ meal_theme, meal_icon, meal_label, day_label, total_calories })),
      activeRecipeIndex,
      activeRecipe: recipes[activeRecipeIndex] || null,
      dailyProgress: this.buildDailyProgress(rawRecommendations.daily_progress),
      dailyProgressNote: String(rawRecommendations.daily_progress?.note || ''),
      nextMealTips: recommendationView.nextMealTips,
      recommendationStatus,
      recipesStatus,
      hasReadyRecipes,
      ...(!preserveSelection ? { showBriefTips: false } : {}),
      tipsAreRecipeSummary: recommendationView.nextMealTips.length > 0
        && recommendationView.nextMealTips.every(tip => String(tip.suggestion).includes('详版摘要·非独立菜单')),
      posterGenerationBlocked: recipesStatus !== 'completed',
      analysisError: meal.analysis_error || '',
      showRecommendationSection: Boolean(recipesStatus || recommendationStatus || hasRecommendationContent),
      hasRecommendationContent,
      recommendationTimedOut: false
    }
    if (preserveSelection && !Object.prototype.hasOwnProperty.call(rawRecommendations, 'daily_progress')) {
      delete fields.dailyProgress
      delete fields.dailyProgressNote
    }
    return { fields, brief }
  },

  patchRecommendations(meal) {
    // 无首份餐食模型时先初始化。已有详情只更新建议，保留正文、海报和展开状态。
    if (!this.data.meal && !this.data.analysis) return this.applyMealData(meal)
    const { fields, brief } = this.recommendationFields(meal, true)
    if (this.data.analysis) fields['analysis.recommendations'] = brief
    else fields.analysis = { identified_foods: [], recommendations: brief }
    updateView(this, fields)
    if (!['pending', 'processing'].includes(fields.recipesStatus)) this.clearRecommendationPolling()
  },

  markAnalysisFinished(meal) {
    if (this._analysisTiming) {
      this._analysisTiming.finished = Date.now()
      this._analysisTiming.failed = meal.analysis_status === 'failed'
    }
    this.stopCorePoll()
    // 仅向本次上传的来源页回传列表所需字段。分享入口不持有回传通道。
    const source = this._uploadChannel
    this._uploadChannel = null
    if (source && (!this.sameSession(source) || String(meal?.id) !== String(this.data.mealId))) return
    if (meal.analysis_status === 'completed' && this._isVisible) vibrateLight()
    clearCache('/api/v1/nutrition', { keepRecent: true })
    if (typeof wx !== 'undefined') wx.setStorageSync('nutritionNeedsRefresh', true)
    if (!source?.channel?.emit || !source.loginAt) return
    const rating = meal.ai_analysis?.nutrition_analysis || meal.nutrition_analysis
    source.channel.emit('uploadFinished', {
      id: meal.id, meal_time: meal.meal_time, meal_type: meal.meal_type,
      analysis_status: this.normalizeGenerationStatus(meal.analysis_status), total_calories: meal.total_calories,
      total_protein: meal.total_protein, total_carbs: meal.total_carbs, total_fat: meal.total_fat,
      overall_score: rating?.overall_score ?? meal.overall_score,
      overall_rating: rating?.overall_rating || meal.overall_rating
    })
  },

  startElapsedTimer() {
    if (!this._elapsedStartedAt) {
      this._elapsedStartedAt = this._analysisTiming?.started || Date.now()
    }
    if (this._elapsedTimer || typeof setInterval !== 'function') return
    const syncText = () => {
      if (!this._isActive || !this._isVisible || this.data.analysisStatus !== 'processing') {
        this.stopElapsedTimer()
        return
      }
      const sec = Math.max(0, Math.floor((Date.now() - this._elapsedStartedAt) / 1000))
      const text = `${sec}s`
      if (text !== this.data.analysisElapsedText) {
        this.setData({ analysisElapsedText: text })
      }
    }
    syncText()
    this._elapsedTimer = setInterval(syncText, 1000)
    if (this._elapsedTimer && typeof this._elapsedTimer.unref === 'function') {
      this._elapsedTimer.unref()
    }
  },

  stopElapsedTimer() {
    if (this._elapsedTimer) {
      clearInterval(this._elapsedTimer)
      this._elapsedTimer = null
    }
  },

  stopCorePoll() {
    clearTimeout(this._coreTimer)
    this._coreTimer = null
    this._coreStarted = 0
    this._coreFailures = 0
    this._coreRevision = (this._coreRevision || 0) + 1
    this.stopElapsedTimer()
  },

  // 只在本次页面内保留耗时。没有照片、食物名称、链接或账号信息。
  showAnalysisTiming() {
    if (require('../../utils/config.js').CHANNEL_LABEL === '正式版' || !this.hasCurrentLogin(true)) return
    const timing = this._analysisTiming
    if (!timing) return
    const lines = []
    const add = (label, begin, end) => {
      if (Number.isFinite(begin) && Number.isFinite(end) && end >= begin) lines.push(`${label} ${end - begin} ms`)
    }
    add('准备图片', timing.started, timing.uploading)
    if (timing.sent) {
      add('上传照片', timing.uploading, timing.sent)
      add('等待保存确认', timing.sent, timing.saved)
    } else add('上传及保存', timing.uploading, timing.saved)
    add('保存后收到初步估算', timing.saved, timing.preview)
    add(timing.failed ? '到收到失败状态' : '到收到完整结果', timing.started, timing.finished)
    if (!timing.finished) add('从准备开始已等待', timing.started, Date.now())
    wx.showModal({ title: '本次饮食分析耗时', content: lines.join('\n'), showCancel: false })
  },

  // 只读状态。新服务可以在预览或详情就绪时直接送回，菜谱有独立的等待窗口。
  scheduleCorePoll(delay) {
    if (!this._isActive || !this._isVisible || this.data.analysisStatus !== 'processing'
        || this._uploadController || !this.data.mealId || this._coreTimer || this._coreBusy || this.data.coreTimedOut) return
    if (!this._coreStarted) this._coreStarted = Date.now()
    this.startElapsedTimer()
    const elapsed = Date.now() - this._coreStarted
    if (elapsed >= CORE_TIMEOUT) {
      this.stopCorePoll()
      updateView(this, { coreTimedOut: true })
      return
    }
    this._coreTimer = setTimeout(() => {
      this._coreTimer = null
      this.pollCoreStatus()
    }, delay ?? (elapsed < 35000 ? 2000 : 5000))
  },

  async pollCoreStatus() {
    if (!this._isVisible || !this.hasCurrentLogin(true) || this._coreBusy || this.data.analysisStatus !== 'processing') return
    if (this._uploadController || !this.data.mealId) return
    const revision = this._coreRevision
    this._coreBusy = true
    let nextDelay
    try {
      const mealId = this.data.mealId
      const seenPreview = Boolean(this.data.preview)
      const status = await getMealAnalysisStatus(mealId, {
        includeMeal: true, seenPreview, timeout: 14000,
        waitMs: this._legacyUpload ? (this._coreFailures ? 0 : 3500) : 4000
      })
      if (!this.hasCurrentLogin(true) || !this._isVisible || this.data.analysisStatus !== 'processing') return
      if (revision !== this._coreRevision || this.data.mealId !== mealId || (status.meal_id && String(status.meal_id) !== String(mealId))) return
      if (status.analysis_status === 'completed') {
        const meal = status.meal
        if (String(meal?.id) === String(mealId) && meal?.analysis_status === 'completed' && meal.meal_type) {
          this._detailRequestSeq = (this._detailRequestSeq || 0) + 1
          this.applyMealData(meal)
        } else {
          const ok = await this.loadMealDetail({ force: true, silent: true })
          if (!ok) throw new Error('暂未读到分析')
        }
      } else if (status.analysis_status === 'failed') {
        this.markAnalysisFinished({ id: this.data.mealId, analysis_status: 'failed' })
        updateView(this, { analysisStatus: 'failed', preview: null, previewFoodList: [], analysisElapsedText: '' })
      } else if (status.preview) {
        this.applyVisionPreview(status.preview)
      }
      this._coreFailures = 0
      if (status.waited_ms >= 500 || (!seenPreview && status.preview)) nextDelay = this._legacyUpload ? 200 : 30
    } catch (error) {
      if (!this.hasCurrentLogin() || revision !== this._coreRevision) return
      nextDelay = this.pollBackoff('_coreFailures')
      console.warn('暂时无法查询识图进度', error.code)
    } finally {
      this._coreBusy = false
      this.scheduleCorePoll(revision === this._coreRevision ? nextDelay : 0)
    }
  },

  pollBackoff(key) {
    const failures = this[key] || 0
    this[key] = failures + 1
    return [500, 1000, 2000][Math.min(failures, 2)]
  },

  normalizeGenerationStatus(value) {
    return typeof value === 'string' ? value.trim().toLowerCase() : ''
  },

  resolveRecipesStatus(source = {}, fallback = '') {
    // 新协议的菜谱状态优先；仅缺失时兼容旧 recommendation_status。
    return this.normalizeGenerationStatus(source?.recipes_status)
      || this.normalizeGenerationStatus(source?.recommendation_status) || fallback
  },

  retryLoad() {
    if (!this.hasCurrentLogin() || !this.data.mealId) return wx.switchTab({ url: '/pages/nutrition/nutrition' })
    return this.loadMealDetail({ force: true, silent: Boolean(this.data.meal) }).then(ok => {
      if (ok === false && this._isActive && this.data.meal) wx.showToast({ title: '暂时无法刷新', icon: 'none' })
    })
  },

  syncRecommendationPolling(status) {
    if (['pending', 'processing'].includes(status)) {
      this.startRecommendationPolling()
    } else {
      this.clearRecommendationPolling()
    }
  },

  startRecommendationPolling({ reset = false } = {}) {
    if (!this._isActive || !this._isVisible || !this.data.mealId) return
    if (reset || !this._recommendationPollStartedAt) this._recommendationPollStartedAt = Date.now()
    if (this._recommendationPollTimer || this._recommendationPollPromise) return
    this.data.recommendationPolling = true
    updateView(this, { recommendationTimedOut: false })
    this.scheduleRecommendationPoll(0)
  },

  scheduleRecommendationPoll(delay = Date.now() - this._recommendationPollStartedAt > 30000 ? 5000 : RECOMMENDATION_POLL_INTERVAL) {
    if (!this._isActive || !this._isVisible) return
    clearTimeout(this._recommendationPollTimer)
    this._recommendationPollTimer = setTimeout(() => {
      this._recommendationPollTimer = null
      this.pollRecommendationStatus()
    }, delay)
  },

  async pollRecommendationStatus() {
    if (!this._isVisible || !this.hasCurrentLogin(true) || this._recommendationPollPromise) return
    if (Date.now() - this._recommendationPollStartedAt >= RECOMMENDATION_POLL_TIMEOUT) {
      this.clearRecommendationPolling({ preserveStart: true })
      this.setData({ recommendationTimedOut: true })
      return
    }

    const mealId = this.data.mealId
    const revision = this._recipeRevision
    const waiting = () => this._isActive && this._isVisible && this.data.mealId === mealId &&
      revision === this._recipeRevision && !this.data.retryingRecommendations
    const pollPromise = getMealAnalysisStatus(mealId, {
      watchRecipes: true, seenRecommendation: this.data.recommendationStatus === 'completed',
      waitMs: this.data.meal ? 4000 : 3500, timeout: 14000
    })
    this._recommendationPollPromise = pollPromise
    let nextDelay
    try {
      const status = await pollPromise
      if (!this.hasCurrentLogin(true) || !waiting()) return
      if (status.meal_id && String(status.meal_id) !== String(mealId)) {
        this.scheduleRecommendationPoll()
        return
      }
      if (status.waited_ms >= 500) nextDelay = 30
      const recipesStatus = this.resolveRecipesStatus(status, this.data.recipesStatus || 'pending')
      const recommendationStatus = this.normalizeGenerationStatus(status?.recommendation_status) || this.data.recommendationStatus
      const hasSummary = recommendationStatus === 'completed' && this.data.recommendationStatus !== 'completed'
        && ['pending', 'processing'].includes(recipesStatus)
      if (recipesStatus === 'completed' || hasSummary) {
        // 服务端只在建议或菜谱首次可展示时附带详情。旧服务保留单独查询。
        if (this._detailPromise) await this._detailPromise
        if (!waiting() || !this.hasCurrentLogin(true)) return
        const meal = status.meal
        if (meal && String(meal.id) === String(mealId) && meal.analysis_status === 'completed'
            && this.resolveRecipesStatus(meal) === recipesStatus && (!hasSummary || meal.recommendation_status === 'completed')) {
          clearCache(`/api/v1/nutrition/meals/${mealId}`)
          this.patchRecommendations({ ...meal, recommendation_status: recommendationStatus })
        } else {
          const ok = await this.loadMealDetail({ force: true, silent: true, recommendationOnly: waiting })
          if (ok === false && waiting()) throw new Error('暂未读到建议')
        }
        this._recipeFailures = 0
        if (waiting() && ['pending', 'processing'].includes(this.data.recipesStatus)) this.scheduleRecommendationPoll(nextDelay)
        return
      }
      this._recipeFailures = 0
      updateView(this, {
        recommendationStatus,
        recipesStatus,
        hasReadyRecipes: false,
        posterGenerationBlocked: true,
        analysisError: status?.analysis_error || ''
      })

      if (recipesStatus === 'failed') {
        this.clearRecommendationPolling()
        return
      }
    } catch (error) {
      if (!this.hasCurrentLogin()) return
      if (!waiting()) return
      nextDelay = this.pollBackoff('_recipeFailures')
      console.warn('查询饮食建议状态失败', error.code)
    } finally {
      if (this._recommendationPollPromise === pollPromise) {
        this._recommendationPollPromise = null
        if (revision !== this._recipeRevision && this._isVisible && this._recommendationPollStartedAt &&
            !this._recommendationPollTimer && !this.data.recommendationTimedOut && !this.data.retryingRecommendations &&
            ['processing', 'pending'].includes(this.data.recipesStatus)) this.startRecommendationPolling()
      }
    }

    if (this._isActive && this._isVisible && ['pending', 'processing'].includes(this.data.recipesStatus)) {
      this.scheduleRecommendationPoll(nextDelay)
    }
  },

  clearRecommendationPolling({ preserveStart = false } = {}) {
    this._recipeRevision = (this._recipeRevision || 0) + 1
    if (this._recommendationPollTimer) clearTimeout(this._recommendationPollTimer)
    this._recommendationPollTimer = null
    if (!preserveStart) this._recommendationPollStartedAt = null
    this.data.recommendationPolling = false
    this._recipeFailures = 0
  },

  retryRecommendations() {
    return this.requestRecommendations(false)
  },

  requestRecommendations(force = false) {
    if (this._recommendationRetryPromise || !this.data.mealId) return this._recommendationRetryPromise
    const prevRecipesStatus = this.data.recipesStatus
    const prevHasReadyRecipes = this.data.hasReadyRecipes
    const prevPosterBlocked = this.data.posterGenerationBlocked
    this.clearRecommendationPolling()
    this.setData({
      retryingRecommendations: true,
      recipesStatus: 'processing',
      hasReadyRecipes: false,
      showBriefTips: false,
      posterGenerationBlocked: true,
      showRecommendationSection: true,
      recommendationTimedOut: false,
      analysisError: ''
    })

    const requestPromise = requestMealRecommendations(this.data.mealId, force)
      .then(() => {
        clearCache(`/api/v1/nutrition/meals/${this.data.mealId}`)
        if (!this.hasCurrentLogin()) return
        this.setData({ retryingRecommendations: false })
        this.startRecommendationPolling({ reset: true })
      })
      .catch(error => {
        console.error('重新生成饮食建议失败:', error)
        if (!this.hasCurrentLogin()) return
        const msg = error.message || '饮食建议生成请求失败'
        if (force && prevHasReadyRecipes && this.data.nextMealRecipes.length > 0) {
          this.setData({
            retryingRecommendations: false,
            recipesStatus: prevRecipesStatus || 'completed',
            hasReadyRecipes: true,
            posterGenerationBlocked: prevPosterBlocked,
            analysisError: ''
          })
          if (typeof wx.showToast === 'function') {
            wx.showToast({ title: msg, icon: 'none', duration: 2800 })
          }
          return
        }
        this.setData({
          retryingRecommendations: false,
          recipesStatus: 'failed',
          posterGenerationBlocked: true,
          analysisError: msg
        })
      })
      .finally(() => {
        if (this._recommendationRetryPromise === requestPromise) this._recommendationRetryPromise = null
      })

    this._recommendationRetryPromise = requestPromise
    return requestPromise
  },

  confirmRegenerateRecommendations() {
    if (this.data.retryingRecommendations) return
    wx.showModal({
      title: '重新生成未来 24 小时建议？',
      content: '系统会结合近期饮食重新生成建议，不会重新上传或识别图片。',
      confirmText: '重新生成',
      confirmColor: '#27624F',
      success: result => {
        if (result.confirm) this.requestRecommendations(true)
      }
    })
  },

  nutrientNumber(value) {
    if (value == null || typeof value === 'boolean' || typeof value === 'object') return null
    if (typeof value === 'string' && !value.trim()) return null
    const number = Number(value)
    return Number.isFinite(number) ? number : null
  },

  formatNutrient(value, digits = 1) {
    const number = this.nutrientNumber(value)
    return number === null ? '—' : String(Number(number.toFixed(digits)))
  },

  macroFields(meal) {
    return {
      total_calories: this.formatNutrient(meal.total_calories, 0),
      total_protein: this.formatNutrient(meal.total_protein),
      total_carbs: this.formatNutrient(meal.total_carbs),
      total_fat: this.formatNutrient(meal.total_fat),
      total_fiber: this.formatNutrient(meal.total_fiber)
    }
  },

  applyVisionPreview(preview) {
    if (!this.data.preview) {
      if (this._analysisTiming) this._analysisTiming.preview = Date.now()
      if (this._isVisible) vibrateLight()
    }
    const rows = Array.isArray(preview.identified_foods) ? preview.identified_foods : []
    const names = Array.isArray(preview.foods) ? preview.foods : []
    const foods = (rows.length ? rows : names.map(name => ({ name }))).map((row, i) => ({
      ...row, name: row?.name || row?.food_name || names[i],
      weight_g: row?.weight_g ?? row?.estimated_weight ?? preview.weights_g?.[i]
    })).filter(row => row.name)
    const portions = foods.slice(0, 8).map(({ name, weight_g }) => {
      const grams = this.nutrientNumber(weight_g)
      return grams >= 1 ? `${name} ${Math.round(grams)} g` : name
    })
    const macros = this.macroFields(preview)
    updateView(this, {
      preview: {
        foods: portions.join('、').slice(0, 160), calories: macros.total_calories, protein: macros.total_protein,
        ...(preview.total_carbs != null ? { carbs: macros.total_carbs } : {}),
        ...(preview.total_fat != null ? { fat: macros.total_fat } : {}),
        ...(preview.total_fiber != null ? { fiber: macros.total_fiber } : {})
      },
      previewFoodList: portions,
      meal: { ...this.data.meal, ...macros },
      calorieRangeText: macros.total_calories,
      analysis: { identified_foods: foods.map(item => this.normalizeFoodItem(item)), recommendations: { action_items: [] } },
      nutrientGrid: this.buildNutrientGrid(preview, foods)
    })
  },

  normalizeFoodItem(item) {
    const name = String(item.food_name || item.name || '未命名食物')
    const weight = this.formatNutrient(item.estimated_weight ?? item.weight_g)
    const color = /香肠|烤肠|腊肠|培根|午餐肉|腊肉|火腿/.test(name)
      ? 'red' : /米饭|面条|馒头|面包|燕麦|红薯|土豆|玉米|杂粮|粥|蔬菜|青菜|西兰花|生菜/.test(name) ? 'green' : 'yellow'
    return {
      name, weightText: weight === '—' ? '克重 —' : `约 ${weight}g`, color,
      calories: this.formatNutrient(item.calories, 0),
      protein: this.formatNutrient(item.protein),
      carbs: this.formatNutrient(item.carbs),
      fat: this.formatNutrient(item.fat),
      notes: item.notes || ''
    }
  },

  buildNutrientGrid(meal, foods) {
    const fields = [
      ['fiber', '膳食纤维', 'g'], ['sugar', '糖', 'g'],
      ['trans_fat', '反式脂肪', 'g'], ['saturated_fat', '饱和脂肪', 'g'],
      ['vitamin_d', '维生素 D', 'µg'], ['vitamin_b6', '维生素 B6', 'mg'],
      ['vitamin_b12', '维生素 B12', 'µg'], ['sodium', '钠', 'mg'],
      ['potassium', '钾', 'mg'], ['calcium', '钙', 'mg'],
      ['iron', '铁', 'mg'], ['purine', '嘌呤', 'mg']
    ]
    return fields.map(([key, label, unit]) => {
      let value = this.nutrientNumber(meal[`total_${key}`])
      let partial = false
      if (value === null) {
        const known = foods.map(food => this.nutrientNumber(food[key])).filter(number => number !== null)
        value = known.length ? known.reduce((sum, number) => sum + number, 0) : null
        partial = known.length > 0 && known.length < foods.length
      }
      return { key, label, unit: value === null ? '' : unit,
        value: this.formatNutrient(value, 2), hasValue: value !== null, partial }
    }).sort((a, b) => Number(b.hasValue) - Number(a.hasValue))
  },

  normalizeActionItems(items) {
    const priorities = { high: 0, medium: 1, normal: 2, low: 3 }
    const labels = { high: '优先', medium: '建议', normal: '建议', low: '可选' }
    const aliases = { '高': 'high', '中': 'medium', '低': 'low', '高优先级': 'high', '中优先级': 'medium', '低优先级': 'low' }
    return (Array.isArray(items) ? items : []).filter(Boolean).map(item => {
      const source = typeof item === 'string' ? { action: item } : item
      const rawPriority = String(source.priority || '').toLowerCase()
      const candidate = aliases[rawPriority] || rawPriority
      const priority = Object.prototype.hasOwnProperty.call(priorities, candidate) ? candidate : 'normal'
      return { action: source.action || '', rationale: source.rationale || '', priority, priorityLabel: labels[priority] }
    }).sort((a, b) => priorities[a.priority] - priorities[b.priority])
  },

  buildDailyProgress(progress = {}) {
    const source = progress || {}
    return [['protein', '蛋白质', 'g'], ['calories', '热量', 'kcal']].map(([key, label, unit]) => {
      const consumed = this.nutrientNumber(source[`${key}_consumed`])
      const target = this.nutrientNumber(source[`${key}_target`])
      const gap = this.nutrientNumber(source[`${key}_gap`])
      const digits = key === 'calories' ? 0 : 1
      return {
        key, label, unit, consumed: this.formatNutrient(consumed, digits),
        target: this.formatNutrient(target, digits),
        gapText: gap === null ? '距目标 —' : gap > 0 ? `距目标 ${this.formatNutrient(gap, digits)} ${unit}`
          : gap < 0 ? `超出目标 ${this.formatNutrient(-gap, digits)} ${unit}` : '已达目标',
        hasProgress: consumed !== null && target !== null && target > 0,
        percent: consumed !== null && target > 0 ? Math.min(100, Math.max(0, consumed / target * 100)) : 0
      }
    })
  },

  formatMealTime(value) {
    if (!value) return ''
    const date = parseSafeDate(value)
    if (!date || Number.isNaN(date.getTime())) return ''
    const month = date.getMonth() + 1
    const day = date.getDate()
    const hour = String(date.getHours()).padStart(2, '0')
    const minute = String(date.getMinutes()).padStart(2, '0')
    return `${month}月${day}日 ${hour}:${minute}`
  },

  formatCalorieRange(summary, fallbackCalories) {
    const low = Number(summary.calorie_range_low)
    const high = Number(summary.calorie_range_high)
    if (low > 0 && high >= low) return `${Math.round(low)}–${Math.round(high)}`
    return this.formatNutrient(fallbackCalories, 0)
  },

  formatConfidence(value) {
    const normalized = String(value || '').toLowerCase()
    const map = {
      high: { label: '高置信度', className: 'confidence-high' },
      medium: { label: '中等置信度', className: 'confidence-medium' },
      low: { label: '低置信度', className: 'confidence-low' }
    }
    return map[normalized] || { label: '未提供', className: 'confidence-unknown' }
  },

  getRatingColor(rating) {
    const colors = {
      '优秀': '#15803D',
      '良好': '#2563EB',
      '一般': '#D97706',
      '需改善': '#D97706',
      '较差': '#DC2626'
    }
    return colors[rating] || '#64748B'
  },

  getNutritionRatingClass(rating) {
    if (['适量', '适中', '合理', '正常', '充足', '均衡'].includes(rating)) return 'rating-good'
    if (['偏高', '偏低', '过甜', '过咸', '过量', '稍高', '稍低'].includes(rating)) return 'rating-warning'
    if (['严重偏高', '严重不足', '严重过量', '过高', '过低'].includes(rating)) return 'rating-danger'
    return 'rating-neutral'
  },

  formatOverallConclusion(primary, fallback) {
    const value = String(primary || fallback || '').replace(/\s+/g, ' ').trim()
    if (!value) return ''
    const firstSentence = (value.match(/^.*?[。！？!?]/) || [value])[0]
    return firstSentence && firstSentence.length >= 18 ? firstSentence : value
  },

  formatListText(value, separator = '、') {
    if (!Array.isArray(value)) return String(value || '')
    return value.map(item => {
      if (typeof item === 'string') return item
      if (!item || typeof item !== 'object') return ''
      return [item.amount || item.quantity || item.weight, item.name || item.ingredient || item.step || item.description]
        .filter(Boolean)
        .join(' ')
    }).filter(Boolean).join(separator)
  },

  normalizeIngredientItems(value) {
    const source = Array.isArray(value)
      ? value
      : (value && typeof value === 'object'
          ? [value]
          : String(value || '').split(/[\n、，,；;]+/))

    return source.map(item => {
      if (typeof item === 'string') return { text: item.trim() }
      if (!item || typeof item !== 'object') return null
      const name = item.name || item.ingredient || item.material || item.description || item.text || ''
      const amount = item.amount ?? item.quantity ?? item.weight ?? item.portion ?? ''
      return { text: [name, amount].filter(part => part !== '').join(' ').trim() }
    }).filter(item => item && item.text)
  },

  normalizeCookingSteps(value) {
    const rawSource = Array.isArray(value) ? value : [value]
    const source = []
    rawSource.forEach(item => {
      if (typeof item !== 'string') {
        if (item) source.push(item)
        return
      }
      const rawText = item.replace(/\r/g, '').trim()
      if (!rawText) return
      const withoutStepNumbers = rawText.replace(/(^|\s)\d{1,2}[.、）)]\s*/g, '$1\n')
      withoutStepNumbers
        .split(/\n+|\s*(?:→|->|；|;)\s*/)
        .filter(Boolean)
        .forEach(step => source.push(step))
    })

    return source.map(item => {
      if (typeof item === 'string') return { text: item.replace(/^\d{1,2}[.、）)]\s*/, '').trim() }
      if (!item || typeof item !== 'object') return null
      const text = item.step || item.description || item.instruction || item.method || item.text || ''
      return { text: String(text).replace(/^\d{1,2}[.、）)]\s*/, '').trim() }
    }).filter(item => item && item.text)
  },

  normalizeDish(dish = {}) {
    const calories = dish.calories ?? dish.estimated_calories ?? dish.calorie ?? dish.kcal ?? dish.energy_kcal
    const protein = dish.protein ?? dish.protein_g ?? dish.estimated_protein
    const ingredients = dish.ingredients
      ?? dish.ingredient_list
      ?? dish.materials
      ?? dish.ingredient_details
    const cookingSteps = dish.cooking_steps
      ?? dish.steps
      ?? dish.method
      ?? dish.instructions
      ?? dish.directions
      ?? dish.preparation
    const ingredientItems = this.normalizeIngredientItems(ingredients)
    const cookingStepItems = this.normalizeCookingSteps(cookingSteps)
    return {
      name: dish.name || dish.dish_name || '',
      calories: Math.round(Number(calories) || 0),
      portion: this.formatListText(dish.portion ?? dish.serving_size ?? dish.serving),
      protein: Number(protein) || 0,
      cooking_time: dish.cooking_time || dish.prep_time || '',
      ingredients: ingredientItems,
      cooking_steps: cookingStepItems,
      hasRecipeDetails: Boolean(ingredientItems.length || cookingStepItems.length),
      health_benefit: dish.health_benefit || dish.benefit || dish.nutrition_benefit || ''
    }
  },

  formatMealRecipeName(recipe = {}, fallbackIndex = 0) {
    const mealName = String(recipe.meal_name || recipe.meal || '下一餐').trim()
    // 兼容重分析前的“次日午餐：菜名”和重分析后的“次日午餐 菜名”。
    const matched = mealName.match(/^(今日|今天|当日|明日|明天|次日|翌日)?\s*(早餐|早饭|午餐|午饭|晚餐|晚饭|加餐|夜宵|breakfast|lunch|dinner|snack)(?:(?:\s*[：:]\s*|\s+)(.+))?$/i)
    const rawMealLabel = matched?.[2] || String(recipe.meal_type || recipe.meal || '下一餐')
    const identitySource = String(matched?.[2] || recipe.meal_type || [rawMealLabel, mealName, recipe.timing].filter(Boolean).join(' ')).toLowerCase()
    const fallbackTypes = ['breakfast', 'lunch', 'dinner', 'snack']
    const mealType = /早餐|早饭|breakfast|morning/.test(identitySource)
      ? 'breakfast'
      : /午餐|午饭|lunch|midday/.test(identitySource)
        ? 'lunch'
        : /晚餐|晚饭|dinner|supper|evening/.test(identitySource)
          ? 'dinner'
          : /加餐|夜宵|点心|snack/.test(identitySource)
            ? 'snack'
            : (fallbackTypes[fallbackIndex] || 'snack')
    const presentation = {
      breakfast: { label: '早餐', icon: '🌅', theme: 'breakfast' },
      lunch: { label: '午餐', icon: '☀️', theme: 'lunch' },
      dinner: { label: '晚餐', icon: '🌙', theme: 'dinner' },
      snack: { label: '加餐', icon: '🍎', theme: 'snack' }
    }[mealType]
    const daySource = matched?.[1] || String(recipe.timing || recipe.recommended_time || '')
    const dayLabel = /明日|明天|次日|翌日/.test(daySource) ? '次日' : /今日|今天|当日/.test(daySource) ? '今日' : ''
    const menuTitle = matched?.[3]?.trim() || mealName
    return {
      mealName,
      mealLabel: presentation.label,
      dayLabel,
      menuTitle,
      icon: presentation.icon,
      theme: presentation.theme
    }
  },

  normalizeMealRecipe(recipe = {}, fallbackIndex = 0) {
    const dishes = Array.isArray(recipe.dishes) ? recipe.dishes.map(item => this.normalizeDish(item)) : []
    const name = this.formatMealRecipeName(recipe, fallbackIndex)
    return {
      meal_name: name.mealName,
      meal_label: name.mealLabel,
      day_label: name.dayLabel,
      menu_title: name.menuTitle,
      meal_icon: name.icon,
      meal_theme: name.theme,
      timing: recipe.timing || recipe.recommended_time || '',
      total_calories: Math.round(Number(recipe.total_calories) || dishes.reduce((sum, dish) => sum + dish.calories, 0)),
      dishes,
      dish_count: dishes.length,
      hasDetailedRecipes: dishes.some(dish => dish.hasRecipeDetails),
      flavor_profile: recipe.flavor_profile || '',
      experience_note: recipe.experience_note || '',
      staple: recipe.staple || null,
      why_this_menu: recipe.why_this_menu || recipe.reason || ''
    }
  },

  processNextMealRecipes(recommendations = {}) {
    const recipeSource = Array.isArray(recommendations.next_meal_recipes)
      ? recommendations.next_meal_recipes
      : (recommendations.next_meal_recipe ? [recommendations.next_meal_recipe] : [])
    const tipSource = Array.isArray(recommendations.next_meal_tips) ? recommendations.next_meal_tips : []

    return {
      nextMealRecipes: recipeSource.map((recipe, index) => this.normalizeMealRecipe(recipe, index)),
      nextMealTips: tipSource.map(tip => typeof tip === 'string'
        ? { meal: '饮食提示', suggestion: tip, health_benefit: '' }
        : {
            meal: tip.meal || '下一餐',
            suggestion: tip.suggestion || '',
            health_benefit: tip.health_benefit || ''
          })
    }
  },

  toggleBriefTips() {
    this.setData({ showBriefTips: !this.data.showBriefTips })
  },

  selectMealRecipe(event) {
    const index = Number(event.currentTarget.dataset.index)
    if (!Number.isInteger(index) || index < 0 || index >= this.data.nextMealRecipes.length) return
    this.setData({ activeRecipeIndex: index, activeRecipe: this.data.nextMealRecipes[index] })
  },

  generatePoster() {
    if (this.data.generatingPoster) return
    if (this.data.posterGenerationBlocked) {
      this.setData({ posterError: '' })
      return
    }
    // 海报地址是短期签名 URL。即使已有 posterUrl，也通过普通接口刷新签名；
    // 服务端缓存命中会返回 generated=false，不会消耗新的生成额度。
    return this.requestPoster(false)
  },

  requestPoster(force, options = {}) {
    if (this._posterPromise) return this._posterPromise
    if (!this.data.meal) return Promise.resolve()

    const { keepPreview = false, propagateError = false } = options
    if (!keepPreview) this._posterRefreshed = false
    this.setData({ generatingPoster: true, showPosterPreview: keepPreview, posterError: '', posterWaitingHidden: false })
    const posterPromise = generateMealPoster(this.data.mealId, force)
      .then(result => {
        if (!result?.poster_url) throw new Error('服务端未返回海报地址')
        const posterUrl = resolveApiUrl(result.poster_url)
        if (!this.hasCurrentLogin(true)) return result
        const posterDigest = String(result.content_digest || '')
        const posterRenderKey = posterDigest.replace(/[^a-zA-Z0-9_-]/g, '-') || String(Date.now())
        const posterVerifiedMetrics = result.verified_metrics || null

        // 先卸载旧图片，再挂载接口刚返回的签名地址。这样即使对象路径相同，
        // content_digest 变化后也不会继续显示微信图片组件中的旧内容。
        this.setData({
          generatingPoster: false,
          showPosterPreview: true,
          posterUrl,
          posterDisplayUrl: '',
          posterRenderKey: '',
          posterImageLoading: true,
          posterImageError: '',
          posterLayoutVersion: result.layout_version || '',
          posterAriaLabel: this.formatPosterAriaLabel(posterVerifiedMetrics),
          posterGenerated: result.generated === true,
          posterError: ''
        }, () => {
          if (!this.hasCurrentLogin(true)) return
          this.setData({
            posterDisplayUrl: posterUrl,
            posterRenderKey
          })
        })
        return result
      })
      .catch(error => {
        console.error('生成海报失败:', error)
        if (!this.hasCurrentLogin()) {
          if (propagateError) throw error
          return null
        }
        const posterError = this.formatPosterRequestError(error)
        this.setData({
          generatingPoster: false,
          posterError
        })
        if (propagateError) throw error
        return null
      })
      .finally(() => {
        if (this._posterPromise === posterPromise) this._posterPromise = null
      })

    this._posterPromise = posterPromise
    return posterPromise
  },

  confirmRegeneratePoster() {
    if (this.data.generatingPoster || this.data.posterGenerationBlocked) return
    wx.showModal({
      title: '重新生成海报？',
      content: '这会重新消耗一次 AI 生成额度，并替换当前海报。',
      confirmText: '重新生成',
      confirmColor: '#B45309',
      success: result => {
        if (result.confirm) this.requestPoster(true)
      }
    })
  },

  closePosterPreview() {
    this.setData({ showPosterPreview: false })
  },

  hidePosterWaiting() {
    this.setData({ posterWaitingHidden: true })
    wx.showToast({ title: '仍在后台等待，请勿重复发起', icon: 'none' })
  },

  onPreviewTap() {},

  callWxApi(name, options) {
    return new Promise((resolve, reject) => {
      wx[name]({ ...options, success: resolve, fail: reject })
    })
  },

  formatVerifiedMetrics(metrics) {
    if (!metrics || typeof metrics !== 'object') return ''
    const definitions = [
      [['calories', 'calories_kcal', 'total_calories', 'energy_kcal'], '热量', 'kcal'],
      [['protein_g', 'total_protein'], '蛋白质', 'g'],
      [['carbs_g', 'total_carbs'], '碳水', 'g'],
      [['fat_g', 'total_fat'], '脂肪', 'g']
    ]
    return definitions
      .map(([keys, label, unit]) => {
        const key = keys.find(candidate => metrics[candidate] !== undefined && metrics[candidate] !== null)
        return key ? `${label} ${metrics[key]}${unit}` : ''
      })
      .filter(Boolean)
      .join(' · ')
  },

  formatPosterAriaLabel(metrics) {
    const metricSummary = this.formatVerifiedMetrics(metrics)
    return metricSummary ? `营养分享海报，${metricSummary}` : '营养分享海报'
  },

  formatPosterRequestError(error = {}) {
    if (error.code === 'TIMEOUT') {
      return '生成等待超过 120 秒，请稍后重试；服务端可能仍在处理中'
    }

    const detail = error.data?.detail
    let backendMessage = error.message
    if (Array.isArray(detail)) {
      backendMessage = detail
        .map(item => typeof item === 'string' ? item : item?.msg || item?.message || '')
        .filter(Boolean)
        .join('；')
    } else if (detail && typeof detail === 'object') {
      backendMessage = detail.message || detail.msg || backendMessage
    } else if (typeof detail === 'string') {
      backendMessage = detail
    }

    return String(backendMessage || '海报生成失败，请检查网络后重试')
  },

  async refreshPosterUrl() {
    await this.requestPoster(false, { keepPreview: true, propagateError: true })
    return this.data.posterUrl
  },

  async downloadPosterWithRefresh(hasRetried = false) {
    const download = await this.callWxApi('downloadFile', {
      url: this.data.posterUrl,
      timeout: 120000
    })
    if (download.statusCode === 403 && !hasRetried) {
      await this.refreshPosterUrl()
      return this.downloadPosterWithRefresh(true)
    }
    if (download.statusCode && download.statusCode >= 400) {
      const error = new Error(download.statusCode === 403 ? '海报链接已过期，请重新打开海报' : '海报下载失败')
      error.code = download.statusCode
      throw error
    }
    return download.tempFilePath
  },

  async savePoster() {
    if (this.data.savingPoster || !this.data.posterUrl) return
    this.setData({ savingPoster: true })

    try {
      const filePath = await this.downloadPosterWithRefresh(false)
      const imageInfo = await this.callWxApi('getImageInfo', { src: filePath })
      if (!imageInfo.width || !imageInfo.height) throw new Error('无法读取海报尺寸')
      await this.callWxApi('saveImageToPhotosAlbum', { filePath })
      if (!this._isActive) return
      this.setData({ savingPoster: false })
      wx.showToast({ title: '已保存完整海报', icon: 'success' })
    } catch (error) {
      console.error('保存海报失败:', error)
      if (!this._isActive) return
      this.setData({ savingPoster: false })
      const message = error.errMsg || error.message || ''
      if (/auth|authorize|permission|deny/i.test(message)) {
        this.showAlbumPermissionGuide()
      } else {
        const failureContent = /timeout/i.test(message)
          ? '海报下载超过 120 秒，请稍后重试。'
          : error.code === 403
            ? '海报链接已过期且刷新失败，请重新打开海报。'
            : '没有保存成功，请检查网络后重试。'
        wx.showModal({
          title: '保存失败',
          content: failureContent,
          showCancel: false,
          confirmText: '我知道了'
        })
      }
    }
  },

  showAlbumPermissionGuide() {
    wx.showModal({
      title: '需要相册权限',
      content: '请在设置中允许保存到相册，返回后可再次点击保存。',
      confirmText: '去设置',
      success: result => {
        if (!result.confirm) return
        wx.openSetting({
          success: setting => {
            if (this._isActive && setting.authSetting['scope.writePhotosAlbum']) this.savePoster()
          }
        })
      }
    })
  },

  async performDelete() {
    wx.showLoading({ title: '删除中…', mask: true })
    try {
      await deleteMeal(this.data.mealId)
      clearCache('/api/v1/nutrition')
      wx.setStorageSync('nutritionNeedsRefresh', true)
      wx.hideLoading()
      wx.showToast({ title: '已删除', icon: 'success' })
      if (this._isActive) wx.navigateBack()
    } catch (error) {
      wx.hideLoading()
      wx.showModal({ title: '删除失败', content: error.message || '请稍后重试', showCancel: false })
    }
  },

  deleteMeal() {
    wx.showModal({
      title: '删除这条记录？',
      content: '删除后无法恢复。',
      confirmText: '删除',
      confirmColor: '#DC2626',
      success: result => {
        if (result.confirm) this.performDelete()
      }
    })
  },

  heroFields(photoPath) {
    const heroImage = this.data.localPhoto || resolveApiUrl(photoPath) || ''
    if (this.data.heroImage === heroImage) return {}
    clearTimeout(this._heroFadeTimer)
    return { heroImage, heroLoaded: false }
  },

  previewHero() {
    if (!this.hasCurrentLogin(true)) return
    const current = this.data.heroImage || this.data.localPhoto || this.data.meal?.photo_path || this.data.openingCard?.thumbnail_path
    if (current && !this.data.imageLoadFailed) wx.previewImage({ current, urls: [current] })
  },

  onImageLoad() {
    if (!this._isActive) return
    this.setData({ heroLoaded: true })
    if (this.data.openingCard) {
      clearTimeout(this._heroFadeTimer)
      this._heroFadeTimer = setTimeout(() => {
        if (this._isActive && this.data.heroLoaded) this.setData({ openingCard: null })
      }, 200)
    }
  },

  onImageError() {
    if (!this.hasCurrentLogin(true)) return
    if (this.data.localPhoto) {
      this.setData({ localPhoto: '', heroLoaded: false, heroImage: this.data.meal?.photo_path || '' })
      return
    }
    if (this._mealMediaUnavailable) return
    const fallback = originalMedia(this.data.meal?.photo_path)
    if (fallback) {
      this.setData({ meal: { ...this.data.meal, photo_path: fallback }, heroImage: fallback, heroLoaded: false })
      return
    }
    this._mealMediaUnavailable = true
    const app = getApp()
    if (!app.globalData.unavailableMealImages) app.globalData.unavailableMealImages = {}
    app.globalData.unavailableMealImages[String(this.data.mealId)] = true
    this.setData({ imageLoadFailed: true, openingCard: null, heroLoaded: false, heroImage: '' })
  },

  onPosterImageLoad() {
    if (!this._isActive) return
    this.setData({ posterImageLoading: false, posterImageError: '' })
  },

  onPosterImageError() {
    const failedUrl = this.data.posterDisplayUrl
    if (!failedUrl || this.data.generatingPoster) return
    if (!this.hasCurrentLogin(true)) return
    const fallback = originalMedia(failedUrl)
    if (fallback) {
      this.setData({ posterUrl: fallback, posterDisplayUrl: fallback })
      return
    }
    // 刷新会换签名。按本次打开预览计次，不能按每个不同的 URL 重试。
    if (this._posterRefreshed) {
      this.setData({ posterImageLoading: false, posterImageError: '海报加载失败，请稍后重新打开' })
      return
    }
    this._posterRefreshed = true
    this.setData({ posterImageLoading: true, posterImageError: '' })
    this.refreshPosterUrl().catch(() => {
      if (this._isActive) {
        this.setData({
          posterImageLoading: false,
          posterImageError: '海报链接刷新失败，请稍后重试',
          posterError: '海报链接刷新失败，请稍后重试'
        })
      }
    })
  },

  onShareAppMessage() {
    if (!this.hasCurrentLogin() || !this.data.mealId) return { title: '饮食分析', path: '/pages/nutrition/nutrition' }
    const meal = this.data.meal || {}
    return {
      title: this.data.mealTypeLabel === MEAL_TYPE_LABELS.snack ? '我的加餐记录' : `我的${this.data.mealTypeLabel} · ${meal.total_calories || 0} 千卡`,
      path: `/pages/nutrition-detail/nutrition-detail?mealId=${this.data.mealId}`,
      imageUrl: this.data.posterUrl || meal.photo_path || ''
    }
  }
})
