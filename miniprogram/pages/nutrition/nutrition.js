const { readSnapshot, writeSnapshot } = require('../../utils/swr-cache.js')
const { updateView } = require('../../utils/view-state.js')
const { getAuthSession, isAuthSessionValid } = require('../../utils/auth.js')
const {
  uploadMeal,
  getMeals,
  openMealRead,
  getMealAnalysisStatus,
  getNutritionDailySummary,
  getNutritionWeekly,
  resolveApiUrl,
  clearCache
} = require('../../utils/request.js')
const { formatLocalDate, parseSafeDate } = require('../../utils/date.js')
const { showPageAuthFailure, loadPageAfterAuthentication, retryPageAuthentication } = require('../../utils/page-auth.js')

const mealImages = require('../../utils/meal-images.js')
const routes = require('../../utils/api-route.js')
const { recentMeals, timingSummary, measure, cardSummary } = require('../../utils/meal-feed.js')
const { CHANNEL_LABEL } = require('../../utils/config.js')
const RECENT = 'nutrition:recent'
const REFRESH_MS = 10 * 60 * 1000

Page({
  data: {
    loading: true,
    ready: false,
    mealsReady: false,
    summaryReady: false,
    coverageReady: false,
    authError: '',
    loadError: '',
    loadingMore: false,
    showingRecent: false,
    listLoading: false,
    submittingPhoto: false,
    uploadStatusText: '正在上传并识别食物…',
    selectedMealType: '', // 将根据时间自动选择
    todaySummary: null,
    meals: [],
    currentPage: 1,
    pageSize: 10,
    hasMore: true,
    // 新增：页面日期显示
    currentDay: '',
    currentWeekday: '',
    // 新增：营养进度数据
    calorieProgress: 0,
    proteinProgress: 0,
    carbsProgress: 0,
    fatProgress: 0,
    calorieProgressText: '0%',
    proteinProgressText: '0%',
    carbsProgressText: '0%',
    fatProgressText: '0%',
    recordedDays: 0,
    expectedDays: 7,
    summaryLabel: '已记录摄入'
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad(options) {
    const openedAt = Date.now()
    console.log('Nutrition page loaded')
    this._isActive = true
    this._thumbnailFallbacks = new Map()
    this._hasShownOnce = false
    this.initPage(openedAt)
  },

  onHide() {
    this._visible = false
    this.stopMealWatches()
  },

  onUnload() {
    this._isActive = false
    this.stopImageObserver()
    this.onHide()
  },


  /**
   * 生命周期函数--监听页面显示
   */
  onShow() {
    const openedAt = Date.now()
    this._visible = true
    this._navigatingToMeal = false
    if (!this._hasShownOnce) {
      this._hasShownOnce = true
      return
    }

    if (!getApp().globalData.isLoggedIn) {
      if (this._loginAt) this.resetSessionView()
      return
    }
    if (this.data.submittingPhoto || this._choosingMedia) return
    if (this.data.authError) this.setData({ authError: '' })
    if (this._loginAt && !this.hasReadSession()) {
      this.resetSessionView()
      return this.initPage(openedAt)
    }
    const newDay = this._today !== formatLocalDate()
    if (newDay) {
      this.resetSessionView()
      updateView(this, this.dateFields())
    }
    this.flushPendingCard()
    const needsRefresh = wx.getStorageSync('nutritionNeedsRefresh')
    const lastRefresh = wx.getStorageSync('nutritionLastRefresh')
    const now = Date.now()

    if (needsRefresh) {
      wx.removeStorageSync('nutritionNeedsRefresh')
      clearCache('/api/v1/nutrition', { keepRecent: true })
      this.loadData({ silent: true, replace: true, openedAt })
      return
    }

    this._resumeImages?.()
    if (!newDay && this.data.loadError) return this.retryLoadData()
    if (!this.data.ready || newDay || !lastRefresh || now - lastRefresh > REFRESH_MS) {
      this.loadData({ silent: true, replace: newDay, openedAt })
    } else {
      if (this._lastRead) this._lastRead.reused = true
      this.watchProcessingMeal(this._mealListRevision)
    }
  },

  /**
   * 页面相关事件处理函数--监听用户下拉动作
   */
  onPullDownRefresh() {
    if (this.data.authError) return this.retryAuthentication().finally(() => wx.stopPullDownRefresh())
    console.log('Pull down refresh')
    // 刷新成功再替换当日快照。断网时仍可回访，上传、删除和退出仍完整失效。
    clearCache('/api/v1/nutrition', { keepRecent: true })
    const app = getApp()
    if (app && app.globalData) {
      app.globalData.unavailableMealImages = {}
    }

    return this.loadData({ silent: false, replace: true, forceImages: true }).finally(() => wx.stopPullDownRefresh())
  },

  /**
   * 页面上拉触底事件的处理函数
   */
  onReachBottom() {
    if (this.data.mealsReady && this.data.hasMore && !this.data.listLoading) {
      this.loadMoreMeals()
    }
  },

  /**
   * 初始化页面
   */
  initPage(openedAt = Date.now()) {
    return loadPageAfterAuthentication(this, loginAt => this.enterMeals(loginAt, openedAt))
  },

  resetSessionView() {
    this.stopImageObserver()
    this.stopMealWatches()
    this._uploadedPhoto = null
    this._pendingCard = null
    const app = getApp()
    if (app.globalData.openingMeal?.loginAt === this._loginAt) delete app.globalData.openingMeal
    this._mealListRevision = (this._mealListRevision || 0) + 1
    this._batch = (this._batch || 0) + 1
    this._thumbnailFallbacks?.clear()
    this._lastRead = null
    this._failedReads = null
    updateView(this, {
      ready: false, meals: [], mealsReady: false, showingRecent: false,
      todaySummary: null, summaryReady: false, coverageReady: false
    })
  },

  enterMeals(loginAt, openedAt = Date.now()) {
    if (this._loginAt && loginAt && this._loginAt !== loginAt) {
      this.resetSessionView()
    }
    this._loginAt = loginAt
    // 只复用已认证用户当日的文字卡片，缩略图签名和完整模型响应不落盘。
    if (wx.getStorageSync('nutritionNeedsRefresh')) {
      clearCache('/api/v1/nutrition', { keepRecent: true })
      wx.removeStorageSync('nutritionNeedsRefresh')
    }
    const warm = this.data.pageSize === 10 && mealImages.take(loginAt)
    const initial = this.dateFields()
    const recent = !warm?.result && !warm?.stale && readSnapshot(RECENT)
    const snapshot = loginAt && recent?.loginAt === loginAt ? recent.cards : null
    if (warm?.stale) {
      // 过期预取只显示只读卡片和内嵌图，不再请求过期的媒体签名。
      const meals = warm.stale.map(card => this.formatMealItem({ ...card, thumbnail_path: '', photo_path: card.thumbnail_path || card.photo_path }))
      Object.assign(initial, { meals, mealsReady: true, showingRecent: true, hasMore: false })
    } else if (Array.isArray(snapshot) && snapshot.length) {
      const previews = mealImages.read(loginAt) || mealImages.localPreviews(loginAt)
      const meals = previews ? snapshot.map(card => ({
        ...card, thumbnail_path: previews.get(String(card.id)) || ''
      })) : snapshot
      Object.assign(initial, { meals, mealsReady: true, showingRecent: true, hasMore: false })
    }
    return this.loadData({ silent: true, replace: true, initial, warm, openedAt })
  },

  onAuthFailure(error) {
    showPageAuthFailure(this, error)
  },

  retryLoadData() {
    if (!this._isActive || this.data.submittingPhoto) return
    const session = getAuthSession()
    if (!getApp().globalData.isLoggedIn || !isAuthSessionValid(session) ||
        (session.loginAt && this._loginAt && session.loginAt !== this._loginAt)) {
      this.resetSessionView()
      return this.initPage()
    }
    if (wx.getStorageSync('nutritionNeedsRefresh') || this._today !== formatLocalDate()) {
      return this.initPage()
    }
    const retry = this._failedReads
    const now = Date.now()
    const valid = retry && retry.generation === mealImages.version() && retry.loginAt === this._loginAt &&
      retry.day === this._today && now >= retry.at && now - retry.at < REFRESH_MS
    return this.loadData({ silent: true, openedAt: now, retry: valid ? retry : null })
  },

  retryAuthentication() {
    const openedAt = Date.now()
    return retryPageAuthentication(this, loginAt => this.enterMeals(loginAt, openedAt))
  },

  /**
   * 初始化日期显示
   */
  dateFields() {
    const now = new Date()
    this._today = formatLocalDate(now)
    const day = now.getDate()
    const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
    const weekday = weekdays[now.getDay()]

    const hour = now.getHours()
    const mealType = hour >= 5 && hour < 10 ? 'breakfast' : hour >= 10 && hour < 15 ? 'lunch' : 'dinner'
    return {
      currentDay: day.toString(),
      currentWeekday: weekday,
      selectedMealType: this.data.submittingPhoto ? this.data.selectedMealType : mealType
    }
  },

  /**
   * 加载数据
   */
  loadData(options = {}) {
    if (this._loadPromise && !options.replace) {
      return this._loadPromise
    }

    const loadPromise = this.performLoadData(options).finally(() => {
      if (this._loadPromise === loadPromise) {
        this._loadPromise = null
      }
    })

    this._loadPromise = loadPromise
    return loadPromise
  },

  // 静默续签也会改变登录时间，不能只依赖业务缓存的版本号。
  hasReadSession(loginAt = this._loginAt) {
    if (!loginAt) return true
    const session = getAuthSession()
    return loginAt === this._loginAt && session?.loginAt === loginAt && isAuthSessionValid(session)
  },

  async performLoadData(options = {}) {
    const { silent = false, retry } = options
    const loginAt = this._loginAt
    const batch = this._batch = (this._batch || 0) + 1
    const generation = mealImages.version()
    const day = formatLocalDate()
    const initial = { ...options.initial, ready: true, loading: true, loadError: '' }
    this._failedReads = null

    // 保留同一批中成功的部分。补汇总时不要重置列表页码和图片。
    const failed = {}
    const readPart = async (key, request) => {
      try {
        return await request
      } catch {
        failed[key] = true
      }
    }
    const coverage = () => readPart('coverage', this.loadWeeklyCoverage(batch, generation))

    try {
      const pending = []
      const shared = (!retry || (retry.meals && retry.summary)) && this.data.pageSize === 10 ? {} : null
      if (!retry || retry.meals) {
        const meals = this.loadRecentMeals(!!options.forceImages, { initial, warm: options.warm, openedAt: options.openedAt, shared })
        if (shared) shared.summary = meals.then(list => list?.summary, () => null)
        pending.push(readPart('meals', meals).then(list => {
          if (list && !list.hasCoverage && this._isActive && batch === this._batch &&
              generation === mealImages.version() && day === formatLocalDate() && this.hasReadSession(loginAt)) return coverage()
        }))
      } else {
        updateView(this, initial)
        if (this._lastRead) this._lastRead.reused = true
        this.watchProcessingMeal(this._mealListRevision)
        if (retry.coverage) pending.push(coverage())
      }
      const read = this._lastRead
      let fallback
      let overviewImages
      const offerCards = (recent, timing) => {
        if (read !== this._lastRead || !Array.isArray(recent?.meals) ||
            recent.meals.length > this.data.pageSize) return
        const ids = recent.meals.map(item => String(item?.id ?? ''))
        if (ids.includes('') || new Set(ids).size !== ids.length) return
        // 旧版可只返回文字。若带有分页信息，空页、总数和记录条数必须一致。
        if (recent.total != null && (!Number.isInteger(recent.total) || recent.total < 0 ||
            ids.length !== Math.min(recent.total, this.data.pageSize))) return
        const first = recent.meals.slice(0, 3)
        if (read.first || read.draw != null) {
          if (read.first && !read.first.overview) this.fillLatePreviews(first, read)
          return
        }
        if (recent.page === 1 && recent.page_size === 10 && recent.total != null &&
            first.every(item => !item.thumbnail_path || mealImages.valid(item.thumbnail_preview))) {
          overviewImages = first
          shared.offer({ ...recent, timing })
          return
        }
        if (read.hasText || !recent.meals.length) return
        fallback = recent.meals.map(item => this.formatMealItem(item))
        const meals = fallback.map(card => ({ ...card, thumbnail_path: '' }))
        updateView(this, { meals, mealsReady: true, currentPage: 1, hasMore: false }, () => {
          read.early = Date.now() - read.start
          if (read.visible == null && read.openedAt != null) read.visible = Date.now() - read.openedAt
        })
      }
      if (!retry || retry.summary) {
        const daily = this.loadTodaySummary(batch, generation, shared?.offer ? offerCards : null, shared)
        pending.push(readPart('summary', daily))
      }
      await Promise.all(pending)
      if (!this._isActive || batch !== this._batch) return
      if (generation !== mealImages.version() || !this.hasReadSession(loginAt)) {
        return this.recoverInvalidatedLoad(options)
      }
      if (day !== formatLocalDate()) {
        updateView(this, { loadError: '日期已变化，请重试' })
        return
      }
      if (overviewImages && read === this._lastRead && read.first && !read.first.overview) {
        this.fillLatePreviews(overviewImages, read)
      }
      // 带图列表两次都失败时才启用单图。保留未更新提示，不能把这批标为刷新成功。
      if (failed.meals && fallback && read === this._lastRead) {
        read.photoFallback = true
        this.stopImageObserver()
        const meals = fallback.map((card, index) => index < 3 ? card : { ...card, thumbnail_path: '' })
        updateView(this, { meals }, () => {
          if (read === this._lastRead && this._isActive && generation === mealImages.version() &&
              day === formatLocalDate() && this.hasReadSession(loginAt)) this.fillVisibleImages(fallback)
        })
      }
      const parts = [failed.meals && '最近记录', failed.summary && '今日汇总', failed.coverage && '近7天统计'].filter(Boolean)
      // 补读成功不延长原有数据的有效期。
      const at = retry?.at ?? Date.now()
      if (parts.length) {
        this._failedReads = { ...failed, at, day, loginAt: this._loginAt, generation }
        updateView(this, { loadError: parts.join('、') + '未更新，请重试' })
        if (failed.meals && (!silent || !this._hasLoadedOnce)) {
          wx.showToast({ title: '最近记录未更新', icon: 'none' })
        }
        return
      }
      this._hasLoadedOnce = true
      wx.setStorageSync('nutritionLastRefresh', at)
    } catch (err) {
      console.error('Load data error:', err?.code)
      if (!this._isActive || batch !== this._batch) return
      this.setData({ loadError: '部分饮食数据加载失败，请重试' })
      if (!silent || !this._hasLoadedOnce) {
        wx.showToast({
          title: '加载失败',
          icon: 'none'
        })
      }
    } finally {
      if (batch === this._batch) updateView(this, { loading: false })
    }
  },

  // 列表先到但缺图时，晚到汇总只能补同一条记录，不能改动文字、顺序或已显示的图。
  fillLatePreviews(cards, read) {
    const patch = {}
    this.data.meals.slice(0, 3).forEach((row, i) => {
      if (read.loaded.has(i) || mealImages.valid(row.thumbnail_path) ||
          (!row.thumbnail_path && !row.image_unavailable)) return
      const id = String(row.id)
      const item = cards.find(card => String(card.id) === id)
      if (!mealImages.valid(item?.thumbnail_preview)) return
      if (row.thumbnail_path) this._thumbnailFallbacks.set(id, row.thumbnail_path)
      patch[`meals[${i}].thumbnail_path`] = item.thumbnail_preview
      if (row.image_unavailable) patch[`meals[${i}].image_unavailable`] = false
    })
    if (!Object.keys(patch).length) return
    this.setData(patch)
    mealImages.save(this._loginAt, this.data.meals)
  },

  // 401 续签会主动清空业务缓存。只在新登录仍有效时重取一次，退出后不再请求。
  recoverInvalidatedLoad(options = {}) {
    const session = getAuthSession()
    const loginAt = session?.loginAt
    if (this._loginAt && !isAuthSessionValid(session)) {
      this.resetSessionView()
      return this.onAuthFailure({ message: '登录已失效，请重新连接' })
    }
    if (loginAt && loginAt !== this._loginAt && !options.recovered && getApp().globalData.isLoggedIn) {
      this.resetSessionView()
      this._loginAt = loginAt
      return this.loadData({ silent: true, replace: true, recovered: true, openedAt: options.openedAt })
    }
    if (!this.data.submittingPhoto && !wx.getStorageSync('nutritionNeedsRefresh')) {
      updateView(this, { listLoading: false, loadError: '饮食记录已更新，请刷新' })
    }
  },

  /**
   * 加载今日营养汇总
   */
  async loadTodaySummary(batch, generation, offerCards, shared) {
    try {
      const today = this.formatDate(new Date())
      const active = () => batch === this._batch && this._isActive && generation === mealImages.version() &&
        today === formatLocalDate() && this.hasReadSession()
      const daily = async () => {
        const start = Date.now()
        const timing = { overview: true, withPhotos: true }
        try {
          const result = await getNutritionDailySummary(today, !!offerCards, offerCards ? measure(timing) : undefined)
          const bundled = offerCards && result && Object.prototype.hasOwnProperty.call(result, 'summary')
          if (bundled && active()) offerCards(result.recent, { ...timing, elapsed: Date.now() - start })
          return { value: bundled ? result.summary : result }
        } catch (error) {
          return { error }
        } finally {
          // 先结束列表可能正在等待的汇总分支，再让汇总尝试取回列表附带的数据。
          shared?.offer?.(null)
        }
      }
      let outcome = shared?.preparedSummary
      // 新线路通常能一次交付图文与汇总。慢线路在 750 ms 时启动旧域名兜底，列表不等它。
      if (!outcome && shared?.summary && routes.canWaitForList()) {
        let timer
        outcome = await Promise.race([
          shared.summary,
          new Promise(resolve => { timer = setTimeout(() => resolve(null), 750) })
        ])
        clearTimeout(timer)
        if (!active()) {
          shared.offer?.(null)
          return
        }
      }
      if (!outcome) {
        const remote = daily()
        outcome = shared?.summary ? await Promise.race([remote, shared.summary]) : await remote
        if (!outcome) outcome = await remote
        if (outcome.error && shared?.summary) outcome = await shared.summary || outcome
      }
      if (!active()) return
      if (outcome.error) throw outcome.error
      const summary = outcome.value

      if (!summary) {
        if (this._isActive) {
          updateView(this, {
            summaryReady: true,
            todaySummary: null,
            calorieProgress: 0,
            proteinProgress: 0,
            carbsProgress: 0,
            fatProgress: 0,
            calorieProgressText: '0%',
            proteinProgressText: '0%',
            carbsProgressText: '0%',
            fatProgressText: '0%',
            summaryLabel: '暂无已记录摄入'
          })
        }
        return
      }

      const totalCalories = summary.total_calories == null ? null : Math.round(Number(summary.total_calories))
      const totalProtein = summary.total_protein == null ? null : Number(summary.total_protein)
      const totalCarbs = summary.total_carbs == null ? null : Number(summary.total_carbs)
      const totalFat = summary.total_fat == null ? null : Number(summary.total_fat)

      // 统一营养目标：优先使用后端下发的个人生效目标，默认与详情页增肌减脂参考一致（1850 kcal / 165g 蛋白）
      const appTargets = getApp()?.globalData?.nutritionTargets || {}
      const targets = summary.targets || appTargets
      const calorieTarget = Number(targets?.calories) || 1850
      const proteinTarget = Number(targets?.protein_g) || 165
      const carbsTarget = Number(targets?.carbs_g) || 160
      const fatTarget = Number(targets?.fat_g) || 60

      // 热量进度（环形图角度，最大360度）
      const calorieProgress = Math.min(360, ((Number.isFinite(totalCalories) ? totalCalories : 0) / calorieTarget) * 360)
      // 宏量元素进度（柱状图百分比，最大100%）
      const proteinProgress = Math.min(100, ((Number.isFinite(totalProtein) ? totalProtein : 0) / proteinTarget) * 100)
      const carbsProgress = Math.min(100, ((Number.isFinite(totalCarbs) ? totalCarbs : 0) / carbsTarget) * 100)
      const fatProgress = Math.min(100, ((Number.isFinite(totalFat) ? totalFat : 0) / fatTarget) * 100)

      const mealCount = summary.meals_count != null
        ? summary.meals_count
        : (summary.meal_count != null ? summary.meal_count : 0)

      if (!this._isActive) return
      updateView(this, {
        summaryReady: true,
        todaySummary: {
          meals_count: mealCount,
          meal_count: mealCount,
          total_calories: Number.isFinite(totalCalories) ? totalCalories : '暂无记录',
          total_protein: Number.isFinite(totalProtein) ? totalProtein.toFixed(1) : '暂无记录',
          total_carbs: Number.isFinite(totalCarbs) ? totalCarbs.toFixed(1) : '暂无记录',
          total_fat: Number.isFinite(totalFat) ? totalFat.toFixed(1) : '暂无记录'
        },
        calorieProgress: calorieProgress,
        proteinProgress: proteinProgress,
        carbsProgress: carbsProgress,
        fatProgress: fatProgress,
        calorieProgressText: Number.isFinite(totalCalories) ? `${Math.round((calorieProgress / 360) * 100)}%` : '暂无记录',
        proteinProgressText: Number.isFinite(totalProtein) ? `${Math.round(proteinProgress)}%` : '暂无记录',
        carbsProgressText: Number.isFinite(totalCarbs) ? `${Math.round(carbsProgress)}%` : '暂无记录',
        fatProgressText: Number.isFinite(totalFat) ? `${Math.round(fatProgress)}%` : '暂无记录',
        summaryLabel: summary.flags?.partial_day ? '已记录摄入 / AI 估算 · 今日仍可继续补充' : '已记录摄入 / AI 估算 · 日参考进度'
      })

    } catch (err) {
      console.warn('Load today summary error:', err?.code)
      throw err
    }
  },

  async loadWeeklyCoverage(batch, generation) {
    try {
      const day = formatLocalDate()
      const weekly = await getNutritionWeekly()
      if (!this._isActive || batch !== this._batch || generation !== mealImages.version() || day !== formatLocalDate() || !this.hasReadSession()) return
      updateView(this, {
        coverageReady: true,
        recordedDays: Number(weekly?.recorded_days) || 0,
        expectedDays: Number(weekly?.expected_days) || 7
      })
    } catch (error) {
      console.warn('Load nutrition coverage error:', error?.code)
      throw error
    }
  },

  /**
   * 加载最近餐食记录
   */
  async loadRecentMeals(forceRefresh = false, options = {}) {
    const revision = this._mealListRevision = (this._mealListRevision || 0) + 1
    const generation = mealImages.version()
    const day = formatLocalDate()
    const loginAt = this._loginAt
    const current = () => this._isActive && revision === this._mealListRevision &&
      generation === mealImages.version() && day === formatLocalDate() && this.hasReadSession(loginAt)
    this.stopMealWatches()
    this._moreMealsPromise = null
    const { initial = {}, openedAt } = options
    const warm = options.warm === undefined
      ? !forceRefresh && this.data.pageSize === 10 && mealImages.take(this._loginAt)
      : options.warm
    const prepared = warm?.result
    if (options.shared && prepared) options.shared.preparedSummary = cardSummary(prepared, day)
    const retained = this.data.mealsReady && this.data.meals.length > 0
    const read = this._lastRead = {
      start: Date.now(), openedAt: retained ? undefined : openedAt, hasText: retained || !!initial.showingRecent,
      loaded: new Set(),
      restored: !!initial.showingRecent && initial.meals?.slice(0, 3).some(row => mealImages.valid(row.thumbnail_path))
    }
    const visible = snapshot => {
      if (read.openedAt == null || read.visible != null) return
      read.visible = Date.now() - read.openedAt
      read.snapshot = snapshot
    }
    if (!prepared) {
      updateView(this, { ...initial, listLoading: true, loadingMore: false },
        initial.showingRecent ? () => visible(true) : undefined)
    }
    try {
      const previews = forceRefresh ? null : mealImages.read(this._loginAt)
      const top = (initial.meals || this.data.meals).slice(0, 3)
      const covered = !!previews && top.length > 0 && top.every(item => previews.has(String(item.id)))
      const overview = !prepared && !covered && options.shared
        ? new Promise(resolve => { options.shared.offer = resolve }) : null
      const result = prepared || await recentMeals({
        warm: warm?.stale ? null : warm, size: this.data.pageSize, previews: covered, overview,
        canRetry: () => current() && !read.first && this._visible !== false && !this.data.submittingPhoto
      })
      if (!current()) {
        if (revision === this._mealListRevision) updateView(this, { listLoading: false })
        return
      }
      const rawMeals = result.meals
      if (read.restored && read.third == null) {
        read.loaded.forEach(i => {
          if (initial.meals[i]?.id !== rawMeals[i]?.id) read.loaded.delete(i)
        })
      }
      read.prefetched = !!prepared
      read.first = result.timing
      read.cached = covered
      this._thumbnailFallbacks = new Map()
      const local = this._uploadedPhoto
      const showLocal = local && local.loginAt === loginAt && local.day === day &&
        rawMeals.slice(0, 3).some(meal => String(meal.id) === local.id)
      if (!showLocal) this._uploadedPhoto = null
      const meals = rawMeals.map(meal => this.formatMealItem(meal, previews,
        showLocal && String(meal.id) === local.id && !mealImages.valid(meal.thumbnail_preview) ? local.src : ''))
      if (!covered || result.timing?.withPhotos) mealImages.save(this._loginAt, meals)
      const days = result.recorded_days
      const hasCoverage = Number.isInteger(days) && days >= 0 && days <= 7
      // 首帧仅跨层传前三张图。后续图片按字段补齐，避免第二次传输整份列表。
      this.stopImageObserver()
      const split = meals.length > 3 && (!retained || meals.slice(3).some(item =>
        item.thumbnail_path && !mealImages.valid(item.thumbnail_path)))
      const rows = split ? meals.map((item, index) =>
        index < 3 ? item : { ...item, thumbnail_path: '' }) : meals
      updateView(this, {
        ...(prepared ? initial : {}),
        ...(hasCoverage ? { coverageReady: true, recordedDays: days, expectedDays: 7 } : {}),
        mealsReady: true,
        showingRecent: false,
        listLoading: false,
        loadingMore: false,
        meals: rows,
        currentPage: 1,
        hasMore: Number(result?.total) > this.data.pageSize
      }, () => {
        read.draw = Date.now() - read.start
        visible(false)
        if (!split || !current()) return
        this.fillVisibleImages(meals)
      })
      if (this._loginAt) writeSnapshot(RECENT, {
        loginAt: this._loginAt,
        cards: meals.map(row => {
          const card = { ...row }
          delete card.thumbnail_path
          return card
        })
      })
      this.watchProcessingMeal(revision)
      return { rawMeals, meals, hasCoverage, summary: cardSummary(result, day) }
    } catch (err) {
      read.error = err.code || 'ERROR'
      read.elapsed = Date.now() - read.start
      if (revision === this._mealListRevision) updateView(this, { listLoading: false })
      console.warn('读取餐食列表失败', err.code)
      throw err
    }
  },

  stopImageObserver() {
    clearTimeout(this._idleImages)
    this._prefetchImages = null
    this._resumeImages = null
    this._imageObserver?.disconnect()
    this._imageObserver = null
  },

  // 原生图片懒加载会预读多屏。远程小图临近屏幕时再决定是否合并下载。
  fillVisibleImages(meals) {
    const pending = new Map()
    const patch = {}
    for (let i = 3; i < meals.length; i++) {
      const item = meals[i]
      const row = this.data.meals[i]
      if (!item.thumbnail_path || row?.id !== item.id || row.thumbnail_path || row.image_unavailable) continue
      const key = `meals[${i}].thumbnail_path`
      if (mealImages.valid(item.thumbnail_path)) patch[key] = item.thumbnail_path
      else pending.set(String(item.id), { key, src: item.thumbnail_path, i })
    }
    if (pending.size) {
      try {
        const generation = mealImages.version()
        const day = formatLocalDate()
        const observer = this._imageObserver = wx.createIntersectionObserver(this, { observeAll: true })
        const active = () => this._imageObserver === observer && generation === mealImages.version() &&
          day === formatLocalDate() && this._isActive && this.hasReadSession()
        // 补图仅取第 4–10 张预览，避免再次取前三图和周统计。
        let group = !this._lastRead?.photoFallback
        let loading = false
        let deferred = null
        const paused = () => this._visible === false || this._choosingMedia || this._uploadPromise || this.data.submittingPhoto
        const fill = (cards = []) => {
          if (!active()) return
          if (paused()) {
            deferred = cards
            this._resumeImages = processVisible
            return
          }
          deferred = null
          const previews = new Map(cards.map(card => [String(card.id), card.thumbnail_preview]))
          const fields = {}
          for (const [id, item] of pending) {
            if (String(this.data.meals[item.i]?.id) !== id) continue
            const src = previews.get(id)
            if (mealImages.valid(src)) {
              this._thumbnailFallbacks.set(id, item.src)
              fields[item.key] = src
            } else if (item.visible) fields[item.key] = item.src
            else continue
            pending.delete(id)
          }
          if (Object.keys(fields).length) this.setData(fields)
          if (previews.size) mealImages.save(this._loginAt, this.data.meals)
          if (!pending.size) this.stopImageObserver()
        }
        let prefetch = false
        const processVisible = () => {
          if (loading || !active()) return
          if (paused()) {
            this._resumeImages = processVisible
            return
          }
          this._resumeImages = null
          if (deferred) return fill(deferred)
          if (!prefetch && ![...pending.values()].some(item => item.visible)) return
          if (!group || !this._visible) return fill()
          group = false
          loading = true
          getMeals({
            page: 1, page_size: this.data.pageSize, card_images: true, compact: true, quick_view: true,
            fast_view: true, preview_offset: 3, preview_limit: 7
          }, { pairedRead: true, timeout: 4000 }).catch(() => null).then(result => {
            loading = false
            fill(Array.isArray(result?.meals) ? result.meals : [])
          })
        }
        // 首屏绘制后空闲补图，与滚动共用同一批请求；缺图或慢图不阻塞预取。
        if (group) {
          this._prefetchImages = () => {
            clearTimeout(this._idleImages)
            this._idleImages = setTimeout(() => {
              if (!active() || !group || loading) return
              prefetch = true
              processVisible()
            }, 100)
          }
          if (this._lastRead?.third != null) this._prefetchImages()
          else this._idleImages = setTimeout(this._prefetchImages, 900)
        }
        observer.relativeToViewport({ bottom: 420 }).observe('.meal-card', entry => {
          const index = Number(entry.id?.match(/^meal-card-(\d+)$/)?.[1])
          const id = String(entry.dataset?.mealId ?? meals[index]?.id)
          const item = pending.get(id)
          if (!item || String(this.data.meals[item.i]?.id) !== id || !active()) return
          item.visible = entry.intersectionRatio > 0
          if (item.visible) processVisible()
        })
      } catch {
        this.stopImageObserver()
        for (const { key, src } of pending.values()) patch[key] = src
      }
    }
    if (Object.keys(patch).length) this.setData(patch)
  },

  onMealImageLoad(event) {
    const read = this._lastRead
    if ((!read?.first && !read?.photoFallback && !read?.restored) || read.third != null) return
    const { rank, mealId } = event.currentTarget.dataset
    const index = Number(rank)
    if (index < 0 || index >= 3 || String(this.data.meals[index]?.id) !== String(mealId)) return
    read.loaded.add(index)
    if (read.loaded.size === 3) {
      read.restoredThird = !read.first && read.restored
      const now = Date.now()
      read.third = now - read.start
      this._prefetchImages?.()
      if (read.openedAt != null) read.visibleThird = now - read.openedAt
    }
  },

  showMealTiming() {
    if (CHANNEL_LABEL === '正式版') return
    wx.showModal({ title: '最近记录加载耗时', content: timingSummary(this._lastRead), showCancel: false })
  },

  stopMealWatches() {
    this._mealWatches?.forEach(watch => clearTimeout(watch.timer))
    this._mealWatches = null
  },

  // 每条记录独立长轮询。同一批的完成通知合并刷新，旧页面的响应不能修改新列表。
  watchProcessingMeal(revision) {
    if (!this._visible || !this._isActive || this._choosingMedia || this.data.submittingPhoto ||
        revision !== this._mealListRevision) return
    const watches = this._mealWatches || (this._mealWatches = new Map())
    this.data.meals.forEach((meal, rank) => {
      if (meal.analysis_status !== 'processing' || watches.has(meal.id)) return
      const watch = { started: Date.now(), checks: 0, failures: 0, seenPreview: !!meal.preview_kcal }
      watches.set(meal.id, watch)
      const active = () => this._mealWatches === watches && this._isActive && this._visible &&
        !this._choosingMedia && !this.data.submittingPhoto && revision === this._mealListRevision &&
        this.data.meals[rank]?.id === meal.id && this.hasReadSession()
      const schedule = delay => {
        if (watch.checks >= 45 || Date.now() - watch.started + delay >= 180000) return
        watch.timer = setTimeout(async () => {
          if (!active()) return
          watch.checks++
          const status = await getMealAnalysisStatus(meal.id, {
            watchList: true, seenPreview: watch.seenPreview,
            waitMs: 4000, timeout: 14000
          }).catch(() => null)
          if (!active()) return
          if (!status || (status.meal_id && String(status.meal_id) !== String(meal.id))) {
            return schedule([500, 1000, 2000][Math.min(watch.failures++, 2)])
          }
          watch.failures = 0
          if (['completed', 'failed'].includes(status.analysis_status)) {
            // 首个完成触发刷新后，新批次会接管仍在处理的全部记录。
            this.stopMealWatches()
            clearCache('/api/v1/nutrition', { keepRecent: true })
            this.loadData({ silent: true, replace: true })
            return
          }
          const firstPreview = !watch.seenPreview && status.preview
          if (firstPreview) {
            watch.seenPreview = true
            const calories = Number(firstPreview.total_calories)
            if (Number.isFinite(calories) && calories > 0) {
              this.setData({ [`meals[${rank}].preview_kcal`]: Math.round(calories) })
            }
          }
          // 不支持等待的旧服务要限制空转。
          schedule(status.waited_ms >= 500 || firstPreview ? 30 : watch.checks < 6 ? 4000 : 8000)
        }, delay)
      }
      schedule(0)
    })
  },

  /**
   * 加载更多餐食记录
   */
  loadMoreMeals() {
    if (this._moreMealsPromise) return this._moreMealsPromise
    if (!this._isActive || this.data.listLoading || this.data.authError || !this.data.hasMore) return Promise.resolve()
    const promise = this.performLoadMoreMeals().finally(() => {
      if (this._moreMealsPromise !== promise) return
      this._moreMealsPromise = null
      if (this._isActive) this.setData({ loadingMore: false })
    })
    this._moreMealsPromise = promise
    return promise
  },

  async performLoadMoreMeals() {
    const revision = this._mealListRevision
    const generation = mealImages.version()
    this.setData({ loadingMore: true })
    const nextPage = this.data.currentPage + 1

    try {
      const result = await getMeals({
        page: nextPage,
        card_images: true,
        fast_view: true,
        quick_view: true,
        compact: true,
        page_size: this.data.pageSize
      })

      if (!this._isActive || revision !== this._mealListRevision) return
      if (generation !== mealImages.version() || !this.hasReadSession()) {
        this.resetSessionView()
        this.initPage()
        return
      }
      if (!Array.isArray(result?.meals)) throw new Error('餐食列表返回异常')
      const rawMeals = result.meals
      const moreMeals = rawMeals.map(meal => this.formatMealItem(meal))
      const existingIds = new Set(this.data.meals.map(meal => String(meal.id)))
      const uniqueMeals = moreMeals.filter(meal => {
        const id = String(meal.id)
        if (existingIds.has(id)) return false
        existingIds.add(id)
        return true
      })
      const patch = {
        currentPage: nextPage,
        hasMore: Number(result?.total) > nextPage * this.data.pageSize
      }
      uniqueMeals.forEach((meal, index) => {
        patch[`meals[${this.data.meals.length + index}]`] = meal
      })
      this.setData(patch)
      this.watchProcessingMeal(revision)

    } catch (err) {
      console.error('Load more meals error:', err)
      if (!this._isActive || revision !== this._mealListRevision) return
      if (generation !== mealImages.version() || !this.hasReadSession()) {
        this.resetSessionView()
        this.initPage()
        return
      }
      wx.showToast({
        title: '加载失败',
        icon: 'none'
      })
    }
  },

  /**
   * 格式化餐食项数据
   */
  formatMealItem(meal, previews, localPhoto = '') {
    const mealTypeMap = {
      breakfast: '早餐',
      lunch: '午餐',
      dinner: '晚餐',
      snack: '加餐'
    }

    // 格式化时间（iOS 安全解析）
    let timeFormatted = ''
    if (meal.meal_time) {
      const date = parseSafeDate(meal.meal_time)
      if (date && !Number.isNaN(date.getTime())) {
        const month = date.getMonth() + 1
        const day = date.getDate()
        const hour = date.getHours()
        const minute = date.getMinutes()
        timeFormatted = `${month}月${day}日 ${hour.toString().padStart(2, '0')}:${minute.toString().padStart(2, '0')}`
      }
    }

    // 根据评分等级计算颜色类
    const getRatingColorClass = (rating) => {
      if (!rating) return ''
      const ratingLower = rating.toLowerCase()
      // 优秀/很好 - 绿色
      if (ratingLower.includes('优秀') || ratingLower.includes('excellent') || ratingLower.includes('很好')) {
        return 'rating-excellent'
      }
      // 良好/好 - 蓝色
      if (ratingLower.includes('良好') || ratingLower.includes('good') || ratingLower === '好') {
        return 'rating-good'
      }
      // 一般/中等/需改善 - 橙色
      if (ratingLower.includes('一般') || ratingLower.includes('fair') || ratingLower.includes('average') || ratingLower.includes('中等') || ratingLower.includes('需改善') || ratingLower.includes('待改善')) {
        return 'rating-fair'
      }
      // 较差/差/不佳 - 红色
      if (ratingLower.includes('较差') || ratingLower.includes('差') || ratingLower.includes('poor') || ratingLower.includes('bad') || ratingLower.includes('不佳') || ratingLower.includes('不健康')) {
        return 'rating-poor'
      }
      return ''
    }

    const nutritionAnalysis = meal.ai_analysis?.nutrition_analysis
      || meal.nutrition_analysis
      || meal.analysis?.nutrition_analysis
      || {}
    const overallRating = nutritionAnalysis.overall_rating || meal.overall_rating || ''
    const ratingColorClass = getRatingColorClass(overallRating)

    const mealId = meal.id || meal.meal_id
    const mealType = mealTypeMap[meal.meal_type] || meal.meal_type || meal.meal_type_label
    const snack = mealType === '加餐' && !localPhoto ? require('../../utils/snack.js').snackThumbnail(meal) : null
    const signed = resolveApiUrl(meal.thumbnail_path)
    const preview = meal.thumbnail_preview || (signed && previews?.get(String(mealId)))
    const immediate = localPhoto || (mealImages.valid(preview) ? preview : '')
    if (immediate && signed) this._thumbnailFallbacks?.set(String(mealId), signed)

    return {
      id: mealId,
      meal_type_label: mealType,
      ...snack,
      meal_time_formatted: timeFormatted,
      total_calories: meal.total_calories == null ? '—' : Math.round(meal.total_calories),
      total_protein: meal.total_protein == null ? '—' : Number(meal.total_protein).toFixed(1),
      total_carbs: meal.total_carbs == null ? '—' : Number(meal.total_carbs).toFixed(1),
      total_fat: meal.total_fat == null ? '—' : Number(meal.total_fat).toFixed(1),
      thumbnail_path: immediate || signed,
      image_unavailable: false,
      overall_rating: overallRating,
      overall_score: nutritionAnalysis.overall_score ?? meal.overall_score ?? null,
      ...(['processing', 'pending', 'failed'].includes(meal.analysis_status)
        ? { analysis_status: meal.analysis_status === 'failed' ? 'failed' : 'processing' } : {}),
      ratingColorClass: ratingColorClass  // 评分颜色类
    }
  },

  onMealImageError(event) {
    if (!this._isActive || !this.hasReadSession()) return
    const mealId = event.currentTarget.dataset.mealId
    const mealKey = String(mealId)
    const rank = Number(event.currentTarget.dataset.rank)
    const mealIndex = Number.isInteger(rank) && String(this.data.meals[rank]?.id) === mealKey
      ? rank : this.data.meals.findIndex(meal => String(meal.id) === mealKey)
    if (mealIndex < 0) return
    const src = this.data.meals[mealIndex].thumbnail_path
    if (!src) return
    if (this._uploadedPhoto?.id === mealKey) this._uploadedPhoto = null
    // 刚上传的临时照片和内嵌小图都只回退一次，不影响详情页原图。
    const signed = this._thumbnailFallbacks?.get(mealKey)
    const fallback = (signed !== src && signed) || routes.originalMedia(src)
    if (mealImages.valid(src)) mealImages.read(this._loginAt)?.delete(mealKey)
    this._thumbnailFallbacks?.delete(mealKey)
    this.setData({
      [`meals[${mealIndex}].thumbnail_path`]: fallback || '',
      [`meals[${mealIndex}].image_unavailable`]: !fallback
    })
  },

  /**
   * 选择餐次类型
   */
  selectMealType(e) {
    if (this._choosingMedia || this.data.submittingPhoto) return
    const { type } = e.currentTarget.dataset
    updateView(this, { selectedMealType: type })
  },

  finishPhotoSelection() {
    if (!this._isActive) return
    this._choosingMedia = false
    if (this.data.submittingPhoto) this.setData({ submittingPhoto: false })
    this._resumeImages?.()
    this.watchProcessingMeal(this._mealListRevision)
  },

  /**
   * 拍照上传
   */
  takePhoto() {
    if (this._choosingMedia || this._preparingPhoto || this._uploadPromise || this._navigatingToMeal || this.data.submittingPhoto) return
    if (this._loginAt && !this.hasReadSession()) {
      this.resetSessionView()
      return this.initPage().then(() => {
        if (this._isActive && this._visible && !this.data.authError && this.hasReadSession()) this.takePhoto()
      })
    }
    // 网络刚切换时与选图并行重新验证直连。上传始终只发一次。
    routes.prepareLogin().catch(() => {})
    this.stopMealWatches()
    const that = this
    const loginAt = this._loginAt ?? getAuthSession()?.loginAt
    if (loginAt && !this._loginAt) this._loginAt = loginAt
    this._mealIdsBeforeUpload = new Set(this.data.meals.map(meal => String(meal.id)))
    this._choosingMedia = true

    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['camera', 'album'],
      camera: 'back',
      sizeType: ['compressed'], // 使用压缩图
      success(res) {
        if (!that._isActive) return
        const tempFiles = Array.isArray(res.tempFiles) ? res.tempFiles : []
        const tempFile = tempFiles[0]
        if (!tempFile?.tempFilePath) {
          that.finishPhotoSelection()
          wx.showToast({ title: '没有读取到图片', icon: 'none' })
          return
        }
        const filePath = tempFile.tempFilePath
        const fileSize = Number(tempFile.size) || 0

        // 检查文件大小，超过 10MB 拒绝（与后端限制一致）
        const maxSize = 10 * 1024 * 1024 // 10MB
        if (fileSize > maxSize) {
          const sizeMB = (fileSize / 1024 / 1024).toFixed(2)
          wx.showModal({
            title: '图片过大',
            content: `图片大小 ${sizeMB}MB 超过限制（10MB）`,
            showCancel: false
          })
          that.finishPhotoSelection()
          return
        }

        that._choosingMedia = false
        const session = getAuthSession(true)
        if (!loginAt || loginAt !== session?.loginAt || !isAuthSessionValid(session)) {
          that.finishPhotoSelection()
          wx.showToast({ title: '登录已更新，请重新选择照片', icon: 'none' })
          return
        }
        that.openOptimisticMeal(filePath, fileSize, loginAt)
      },
      fail(err) {
        that.finishPhotoSelection()
        if (!/cancel/i.test(err?.errMsg || '')) {
          wx.showToast({
            title: '选择照片失败',
            icon: 'none'
          })
        }
      }
    })
  },

  openOptimisticMeal(localPhoto, fileSize, loginAt) {
    const app = getApp()
    const started = Date.now()
    const tempId = `photo-${started}-${Math.random().toString(36).slice(2, 9)}`
    const listeners = new Set()
    const draft = {
      tempId, localPhoto, loginAt, day: formatLocalDate(started),
      mealType: this.data.selectedMealType, mealTime: new Date(started), notes: this.data.notes || '',
      uploadState: 'compressing', uploadProgress: 8
    }
    const controller = {
      ...draft, timing: { started },
      subscribe(listener) {
        listeners.add(listener)
        listener(controller)
        return () => listeners.delete(listener)
      },
      publish: patch => {
        Object.assign(controller, patch)
        for (const listener of listeners) {
          // 视图异常不能把已保存的照片误判为上传失败，触发二次上传。
          try { listener(controller) } catch { console.warn('饮食详情进度更新失败') }
        }
        if (controller.uploadState === 'upload_error' && !listeners.size && this._visible && !this._navigatingToMeal) {
          wx.showToast({ title: controller.uploadError, icon: 'none' })
        }
      },
      retry: () => {
        if (controller.uploadState !== 'upload_error' || this._uploadPromise || this._preparingPhoto) return
        controller.timing = { started: Date.now() }
        controller.publish({ uploadState: 'compressing', uploadProgress: 8, uploadError: '' })
        prepare()
      }
    }
    const prepare = () => {
      this._preparingPhoto = true
      Promise.resolve().then(() => {
        if (!this._isActive || !this.hasReadSession(loginAt) || controller.day !== formatLocalDate()) {
          this._preparingPhoto = false
          controller.publish({ uploadState: 'upload_error', uploadError: '登录或日期已变化，请返回重新选择照片' })
          return
        }
        this.compressImage(localPhoto, fileSize, loginAt, controller)
      })
    }
    const opening = { ...draft, optimistic: true, controller }
    app.globalData.openingMeal = opening
    this._navigatingToMeal = true
    wx.navigateTo({
      url: `/pages/nutrition-detail/nutrition-detail?tempId=${tempId}`,
      events: {
        uploadFinished: result => {
          if (this._pendingCard?.controller !== controller || String(result?.id) !== String(controller.meal?.id)) return
          this._pendingCard.result = result
          this.flushPendingCard()
        }
      },
      fail: () => {
        if (app.globalData.openingMeal === opening) delete app.globalData.openingMeal
        this._navigatingToMeal = false
        this.flushPendingCard()
        wx.showToast({ title: '详情未打开，请在最近记录查看上传结果', icon: 'none' })
      }
    })
    prepare()
  },

  // 页面切走后只保留内存中的待插入卡片，返回或收到最终结果时再跨层传输。
  flushPendingCard() {
    const pending = this._pendingCard
    if (!pending) return
    this._pendingCard = null
    const { controller, result } = pending
    if (!this._isActive || !this.hasReadSession(controller.loginAt) || controller.day !== formatLocalDate()) return
    const meal = { ...controller.meal, ...result }
    meal.meal_type = meal.meal_type || controller.mealType
    meal.meal_time = meal.meal_time || controller.mealTime
    this.prependUploadedMeal(meal, controller.localPhoto, controller.loginAt, controller.day)
    if (this._visible) this.watchProcessingMeal(this._mealListRevision)
  },

  compressImage(filePath, originalSize, loginAt = this._loginAt, controller = null) {
    this._preparingAt = controller?.timing.started || Date.now()
    const fail = () => {
      this._preparingPhoto = false
      if (!this._isActive) return
      if (controller) {
        controller.publish({ uploadState: 'upload_error', uploadError: '图片处理失败，请重试或重新选图' })
        return
      }
      this.finishPhotoSelection()
      wx.showModal({ title: '图片处理失败', content: '请重新选择照片或使用相机拍照', showCancel: false })
    }
    const send = path => {
      this._preparingPhoto = false
      if (!path) return fail()
      if (this._isActive) this.uploadImage(path, loginAt, controller)
    }
    wx.getImageInfo({
      src: filePath,
      fail,
      success: ({ width, height, type }) => {
        if (!this._isActive) return
        const edge = Math.max(width, height)
        // 选图流程与服务端识图尺寸一致。保留旧版无会话直接调用的图片规格。
        const legacy = !controller && !loginAt
        const maxEdge = legacy ? 1600 : 1280
        const jpeg = /^(jpe?g)$/i.test(type || '') && /\.jpe?g$/i.test(filePath)
        if (jpeg && edge > 0 && edge <= maxEdge && originalSize > 0 && originalSize <= (legacy ? 640 : 300) * 1024) {
          return send(filePath)
        }
        const scale = edge > maxEdge ? maxEdge / edge : 1
        wx.compressImage({
          src: filePath, quality: 78,
          ...(scale < 1 ? {
            compressedWidth: Math.max(1, Math.round(width * scale)),
            compressedHeight: Math.max(1, Math.round(height * scale))
          } : {}),
          success: result => send(result.tempFilePath),
          fail
        })
      }
    })
  },

  /**
   * 上传图片
   */
  uploadImage(filePath, loginAt = this._loginAt, controller = null) {
    if (this._uploadPromise) return this._uploadPromise

    const mealType = controller?.mealType || this.data.selectedMealType
    const sameLogin = () => !loginAt || (loginAt === this._loginAt && loginAt === getAuthSession()?.loginAt)
    this._uploadStartedAt = Date.now()
    const timing = {
      started: this._preparingAt || this._uploadStartedAt,
      uploading: this._uploadStartedAt
    }
    this._preparingAt = null
    if (controller) {
      controller.timing = timing
      controller.publish({ uploadState: 'uploading', uploadProgress: 0 })
    } else this.setData({ submittingPhoto: true, uploadStatusText: '正在上传照片…' })
    let lastProgress = -1

    const sessionChanged = title => {
      if (controller) {
        controller.publish({ uploadState: 'upload_error', uploadError: title })
        return
      }
      this.setData({ submittingPhoto: false })
      wx.showToast({ title, icon: 'none', duration: 2800 })
      if (typeof getApp().whenAuthenticated !== 'function') return
      this.resetSessionView()
      this.initPage()
    }
    if (!sameLogin() || (controller && controller.day !== formatLocalDate())) {
      sessionChanged('登录或日期已变化，请重新选择照片')
      return Promise.resolve(null)
    }
    const mealTime = controller?.mealTime || new Date(this._uploadStartedAt)
    const notes = controller?.notes || ''
    const onProgress = ({ progress } = {}) => {
      if (!this._isActive || !Number.isFinite(progress) || timing.saved) return
      if (progress >= 100 && !timing.sent) timing.sent = Date.now()
      if (controller) {
        if (controller.timing !== timing || controller.uploadState !== 'uploading') return
        const percent = Math.min(100, Math.round(progress))
        if (percent > controller.uploadProgress) controller.publish({ uploadProgress: percent })
        return
      }
      if (!this.data.submittingPhoto) return
      const step = Math.floor(progress / 10) * 10
      if (step <= lastProgress) return
      lastProgress = step
      this.setData({ uploadStatusText: step >= 100 ? '正在保存记录…' : `正在上传照片 ${step}%` })
    }
    const saved = result => {
      if (!this._isActive) return result
      if (!controller) this.setData({ submittingPhoto: false })
      if (!sameLogin()) {
        sessionChanged('照片已保存，请刷新确认，勿重复上传')
        return result
      }
      try {
        clearCache('/api/v1/nutrition', { keepRecent: true })
        wx.setStorageSync('nutritionNeedsRefresh', true)
      } catch (storageErr) {
        console.warn('更新本地饮食缓存状态失败', storageErr)
      }
      if (formatLocalDate(mealTime) !== formatLocalDate()) {
        sessionChanged('日期已变化，请返回核对最近记录')
        return result
      }
      timing.saved = Date.now()
      if (!controller) {
        this.openUploadedMeal(result, filePath, timing)
        return result
      }
      const meal = {
        ...result, id: result.id || result.meal_id, meal_type: result.meal_type || mealType,
        meal_time: result.meal_time || mealTime.getTime(), notes: result.notes ?? notes
      }
      this._pendingCard = { controller }
      controller.publish({ uploadState: 'saved', uploadProgress: 100, meal })
      if (!this._navigatingToMeal) {
        this.flushPendingCard()
        if (this._visible) this.loadData({ silent: true, replace: true })
      }
      return meal
    }
    const uploadPromise = Promise.resolve()
      .then(() => uploadMeal(filePath, mealType, mealTime, notes, { onProgress, loginAt }))
      .then(result => {
        if (!result?.id && !result?.meal_id) throw { code: -1, message: '暂未收到记录编号' }
        return saved(result)
      })
      .catch(async err => {
        if (!this._isActive) return null
        if (!sameLogin() || err.code === 'SESSION_CHANGED' || err.code === 401) {
          sessionChanged(err.code === 'SESSION_CHANGED' || err.code === 401
            ? '登录已更新，请重新选择照片' : '登录有变，请先核对最近记录')
          return null
        }
        console.warn('上传未确认', err.code)

        // 网关未返回写入结果时只查一次列表，避免重传照片触发额外识图。
        if (['TIMEOUT', -1, 502, 504, 520, 522, 524].includes(err.code)) {
          if (!controller) this.setData({ uploadStatusText: '正在核对最近记录…' })
          const recoveredMeal = await this.recoverMealAfterUploadTimeout(mealType)
          if (!this._isActive) return null
          if (!sameLogin()) {
            sessionChanged('登录有变，请先核对最近记录')
            return null
          }
          if (controller) {
            if (recoveredMeal) return saved(recoveredMeal)
            controller.publish({ uploadState: 'upload_error', uploadError: '暂时无法确认上传结果。请先核对最近记录，以免重复上传。' })
            return null
          }
          this.setData({ submittingPhoto: false })
          if (recoveredMeal) {
            this.openMealDetail(recoveredMeal.id || recoveredMeal.meal_id)
            return recoveredMeal
          }
          if (!this._isActive) return null
          wx.showModal({
            title: '暂时无法确认上传结果',
            content: '照片可能已保存，请稍后刷新最近记录，避免重复上传。',
            showCancel: false
          })
          return null
        }

        if (!controller) this.setData({ submittingPhoto: false })

        let errorMessage = err.message || '请稍后重试'

        // 针对不同错误码提供友好提示
        if (err.code === 413) {
          errorMessage = '图片文件过大（限制 10MB）'
        } else if (err.code === 500) {
          // 500 错误可能是图片格式问题
          if (err.message && err.message.includes('cannot identify')) {
            errorMessage = '图片格式不支持\n建议：\n1. 使用相机重新拍照\n2. 或选择 JPG/PNG 格式图片'
          } else {
            errorMessage = '服务器处理失败\n' + (err.message || '请稍后重试')
          }
        } else if (err.code === 422) {
          errorMessage = '请求参数错误'
        }

        if (controller) {
          controller.publish({ uploadState: 'upload_error', uploadError: errorMessage })
          return null
        }
        wx.showModal({
          title: '上传失败',
          content: errorMessage,
          showCancel: false
        })
        return null
      })
      .finally(() => {
        if (this._uploadPromise === uploadPromise) this._uploadPromise = null
        this._resumeImages?.()
        if (!this._navigatingToMeal) {
          this.watchProcessingMeal(this._mealListRevision)
        }
      })

    this._uploadPromise = uploadPromise
    return uploadPromise
  },

  openUploadedMeal(meal, localPhoto = '', timing = null) {
    const mealId = meal?.id || meal?.meal_id
    if (!mealId || !this._isActive) return

    const app = getApp()
    const loginAt = this._loginAt ?? getAuthSession()?.loginAt
    const day = formatLocalDate()
    const pending = { meal, localPhoto, loginAt, day, timing, legacyUpload: !timing }
    app.globalData.openingMeal = pending
    const revision = this.prependUploadedMeal(meal, localPhoto, loginAt, day)
    this._navigatingToMeal = true
    wx.navigateTo({
      url: `/pages/nutrition-detail/nutrition-detail?mealId=${mealId}`,
      events: {
        uploadFinished: result => {
          const session = getAuthSession()
          const row = this.data.meals[0]
          if (!this._isActive || this._mealListRevision !== revision || !loginAt ||
              this._loginAt !== loginAt || session?.loginAt !== loginAt || !isAuthSessionValid(session) ||
              formatLocalDate() !== day || String(result?.id) !== String(mealId) ||
              String(row?.id) !== String(mealId) || row.analysis_status !== 'processing') return
          // 只替换新卡片的状态与营养字段，保留已绘制的本地照片或回退图。
          if (result.analysis_status === 'failed') this.setData({ 'meals[0].analysis_status': 'failed' })
          else if (result.analysis_status === 'completed') this.setData({
            'meals[0]': {
              ...this.formatMealItem(result),
              thumbnail_path: row.thumbnail_path,
              image_unavailable: row.image_unavailable
            }
          })
        }
      },
      fail: () => {
        this._navigatingToMeal = false
        if (app.globalData.openingMeal !== pending) return
        delete app.globalData.openingMeal
        if (!this._isActive || this._mealListRevision !== revision) return
        this.watchProcessingMeal(this._mealListRevision)
        wx.showToast({ title: '已保存，请从最近记录查看', icon: 'none' })
      }
    })
  },

  prependUploadedMeal(meal, localPhoto, loginAt, day) {
    const mealId = meal.id || meal.meal_id
    this.stopMealWatches()
    this._uploadedPhoto = localPhoto && loginAt ? { src: localPhoto, id: String(mealId), loginAt, day } : null
    const revision = this._mealListRevision = (this._mealListRevision || 0) + 1
    this.stopImageObserver()
    if (!this._thumbnailFallbacks) this._thumbnailFallbacks = new Map()
    // 仅重发一页，避免滚动后的图片一起跨层传输。跳转或刷新失败也能从第二页继续。
    const { meals, pageSize, hasMore } = this.data
    const first = meals.slice(0, pageSize).filter(item => String(item.id) !== String(mealId))
    first.unshift(this.formatMealItem(meal, null, localPhoto))
    this.setData({
      mealsReady: true, listLoading: false, showingRecent: false,
      meals: first.slice(0, pageSize), currentPage: 1,
      hasMore: hasMore || meals.length > pageSize || first.length > pageSize
    })

    return revision
  },

  async recoverMealAfterUploadTimeout(mealType) {
    clearCache('/api/v1/nutrition', { keepRecent: true })
    wx.setStorageSync('nutritionNeedsRefresh', true)
    const generation = mealImages.version()
    try {
      const { meals: rawMeals = [] } = await getMeals({
        page: 1, page_size: this.data.pageSize, compact: true, quick_view: true, card_images: false
      }, { pairedRead: true })
      if (!this._isActive || generation !== mealImages.version()) return null
      const beforeIds = this._mealIdsBeforeUpload || new Set()
      const candidates = rawMeals.filter(meal => {
        const id = meal.id || meal.meal_id
        if (!id || beforeIds.has(String(id)) || meal.meal_type !== mealType || !meal.created_at) return false
        // meal_time 仅精确到分钟，不能据此猜测上一次上传。
        const created = parseSafeDate(meal.created_at)
        return created && created.getTime() >= this._uploadStartedAt - 5000 && created.getTime() <= Date.now() + 5000
      })
      // 只跳转至唯一匹配的新记录，轻量列表不能直接当作详情渲染。
      return candidates.length === 1 ? candidates[0] : null
    } catch (error) {
      console.warn('上传超时后检查餐食记录失败:', error)
      return null
    }
  },

  /**
   * 查看餐食详情
   */
  viewMealDetail(e) {
    this.openMealDetail(e.currentTarget.dataset.mealId)
  },

  openMealDetail(mealId) {
    if (this._openingDetail || !mealId || !this.hasReadSession()) return
    const row = this.data.meals.find(item => String(item.id) === String(mealId))
    const app = getApp()
    const opening = row && { row, loginAt: this._loginAt, day: formatLocalDate() }
    if (opening && this._loginAt && !row.analysis_status) {
      // 不等页面初始化。接手同一份成功或失败结果，失败时不重复请求。
      opening.generation = mealImages.version()
      opening.read = openMealRead(mealId).then(meal => ({ meal }), error => ({ error }))
    }
    app.globalData.openingMeal = opening
    this._openingDetail = true
    const typeHint = row?.meal_type_label === '加餐' ? '&mealType=snack' : ''
    wx.navigateTo({
      url: `/pages/nutrition-detail/nutrition-detail?mealId=${mealId}${typeHint}`,
      complete: () => { this._openingDetail = false },
      fail: () => {
        if (app.globalData.openingMeal === opening) delete app.globalData.openingMeal
      }
    })
  },


  /**
   * 格式化日期为 YYYY-MM-DD
   */
  formatDate(date) {
    return formatLocalDate(date)
  }
})
