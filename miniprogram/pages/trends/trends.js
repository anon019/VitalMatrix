const { updateView, lightHaptic, loadWithSnapshot } = require('../../utils/view-state.js')
// pages/trends/trends.js
const {
  getTrendsBundle,
  getOuraSleepGrouped,
  getOuraReadiness,
  getOuraActivity,
  getOuraStress,
  getOuraSpo2,
  getTrainingTrends,
  getOuraHeartrateDetails,
  legacyFallback,
  getDashboard,
  getTrendsOverview,
  getNutritionWeekly
} = require('../../utils/request.js')
const { formatLocalDate, getRecentLocalDates, parseSafeDate } = require('../../utils/date.js')
const { readSnapshot, writeSnapshot } = require('../../utils/swr-cache.js')
const { showPageAuthFailure, retryPageAuthentication, resumePage, needsRefresh, loadView } = require('../../utils/page-auth.js')

const TRENDS_SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000

// 保留分类锚点，仅在图表接近视口时交付有值的柱列。
const SERIES = {
  training: ['fatBurnData', 'zone2Data', 'caloriesData'],
  sleep: ['sleepScoreData', 'totalSleepData', 'deepSleepData', 'remSleepData', 'hrvData', 'rhrData', 'spo2Data', 'breathData', 'hrPositionData'],
  activity: ['readinessData', 'activityScoreData', 'stepsData', 'sedentaryData'],
  recovery: ['stressedData', 'restoredData']
}

// 同一组日期可能画多张图。每批响应只为每个数据源建一次索引。
function indexByDay(rows) {
  if (!Array.isArray(rows)) return rows
  const index = Object.create(null)
  for (const row of rows) index[row.date] = row
  return index
}

Page({
  data: {
    loading: true,
    authError: '',
    loadError: '',
    hasContent: false,
    mounted: {},
    missing: {},
    selectedDays: 7,
    dayOptions: [
      { days: 7, label: '7天' },
      { days: 14, label: '14天' },
      { days: 30, label: '30天' }
    ],
    selectedDate: '', selectedBarInfo: null,
    dateRange: '',
    trendAnchors: [
      { key: 'nutrition', label: '饮食', icon: '🥗' },
      { key: 'training', label: '运动', icon: '🏃' },
      { key: 'sleep', label: '睡眠', icon: '🌙' },
      { key: 'activity', label: '活动', icon: '🎯' },
      { key: 'recovery', label: '恢复', icon: '🌿' }
    ],
    // Polar 训练数据
    fatBurnData: [],
    avgFatBurn: 0,
    fatBurnAvgPercent: 50,
    fatBurnLabelBelow: false,
    zone2Data: [],
    avgZone2: 0,
    zone2AvgPercent: 50,
    zone2LabelBelow: false,
    caloriesData: [],
    avgCalories: 0,
    caloriesAvgPercent: 50,
    caloriesLabelBelow: false,

    // Oura 睡眠数据
    sleepScoreData: [],
    avgSleepScore: 0,
    sleepScoreAvgPercent: 50,
    sleepScoreLabelBelow: false,
    totalSleepData: [],
    avgTotalSleep: 0,
    totalSleepAvgPercent: 50,
    totalSleepLabelBelow: false,
    deepSleepData: [],
    avgDeepSleep: 0,
    deepSleepAvgPercent: 50,
    deepSleepLabelBelow: false,
    remSleepData: [],
    avgRemSleep: 0,
    remSleepAvgPercent: 50,
    remSleepLabelBelow: false,

    // Oura 准备度/活动数据
    readinessData: [],
    avgReadiness: 0,
    readinessAvgPercent: 50,
    readinessLabelBelow: false,
    hrvData: [],  // HRV心率变异性
    avgHrv: 0,
    hrvAvgPercent: 50,
    hrvLabelBelow: false,
    rhrData: [],  // 静息心率
    avgRhr: 0,
    rhrAvgPercent: 50,
    rhrLabelBelow: false,
    activityScoreData: [],
    avgActivityScore: 0,
    activityScoreAvgPercent: 50,
    activityScoreLabelBelow: false,
    stepsData: [],
    avgSteps: 0,
    stepsAvgPercent: 50,
    stepsLabelBelow: false,
    sedentaryData: [],
    avgSedentary: 0,
    sedentaryAvgPercent: 50,
    sedentaryLabelBelow: false,
    spo2Data: [],  // 血氧饱和度
    avgSpo2: 0,
    spo2AvgPercent: 50,
    spo2LabelBelow: false,
    breathData: [],  // 呼吸频率
    avgBreath: 0,
    breathAvgPercent: 50,
    breathLabelBelow: false,

    // Oura 压力数据
    stressedData: [],
    avgStressed: 0,
    stressedAvgPercent: 50,
    stressedLabelBelow: false,
    restoredData: [],
    avgRestored: 0,
    restoredAvgPercent: 50,
    restoredLabelBelow: false,

    // Oura 心率恢复数据
    hrPositionData: [],  // 最低心率出现位置百分比
    avgHrPosition: 0,
    hrPositionAvgPercent: 50,
    hrPositionLabelBelow: false,
    nutritionTrendCards: [],
    nutritionOptions: [],
    nutritionField: 'calories',
    showAllNutrition: false,
    nutritionRecordedDays: 0,
    nutritionExpectedDays: 7,
  },

  onLoad() {
    this._isActive = true
    this._visible = true
    this._hasShownOnce = false
    return loadWithSnapshot(this, 'trends:' + this.data.selectedDays,
      snapshot => this.setDateRange(this.data.selectedDays, {}, snapshot),
      () => this.loadData({ silent: true }))
  },

  onUnload() {
    this._isActive = false
    this.onHide()
  },

  onHide() {
    this._visible = false
    this.disconnectCharts()
  },

  onShow() {
    this._visible = true
    if (!this._hasShownOnce) {
      this._hasShownOnce = true
      return
    }

    if (this.onLoginSuccess()) return
    if (this._rangeDay !== formatLocalDate()) {
      this.switchRange(this.data.selectedDays)
      return
    }
    const lastRefresh = wx.getStorageSync('trendsLastRefresh')
    const now = Date.now()

    const app = getApp()
    if (app.globalData.isLoggedIn && (!lastRefresh || needsRefresh(this) || this.data.loadError || formatLocalDate(lastRefresh) !== formatLocalDate() || now - lastRefresh > 10 * 60 * 1000)) {
      this.loadData({ silent: true })
    }
    if (this._viewModel) this.observeCharts()
  },

  onLoginSuccess() {
    if (!resumePage(this)) return false
    this.setDateRange()
    this.loadData({ silent: true })
    return true
  },

  resetSessionState() {
    this.disconnectCharts()
    this._viewModel = null
    this._mounted = {}
    this._bundleViews = null
    this._rangeDay = ''
  },

  onAuthFailure(error) {
    showPageAuthFailure(this, error)
  },

  retryAuthentication() {
    return retryPageAuthentication(this, () => this.loadData({ silent: true }))
  },

  retryLoad() {
    return this.loadData({ silent: false })
  },

  onPullDownRefresh() {
    if (this.data.authError) return this.retryAuthentication().finally(() => wx.stopPullDownRefresh())
    return this.retryLoad().finally(() => wx.stopPullDownRefresh())
  },

  setDateRange(days = this.data.selectedDays || 7, patch = {}, snapshot) {
    this._rangeDay = formatLocalDate()
    const today = new Date()
    const start = new Date(today)
    start.setDate(start.getDate() - (days - 1))

    const formatDate = (date) => {
      const month = date.getMonth() + 1
      const day = date.getDate()
      return `${month}/${day < 10 ? '0' + day : day}`
    }

    const range = {
      ...patch,
      dateRange: `${formatDate(start)} - ${formatDate(today)}`
    }
    // 已有同日图表时一次替换周期、标题与可见图表，避免中间的空白页。
    if (snapshot) this.renderTrends(snapshot, range)
    else updateView(this, range)
  },

  selectDayRange(event) {
    const days = Number(event.currentTarget.dataset.days)
    if (![7, 14, 30].includes(days) || days === this.data.selectedDays) return
    lightHaptic()
    return this.switchRange(days)
  },

  switchRange(days) {
    if (!getApp().globalData.isLoggedIn) return
    this.disconnectCharts()
    this._viewModel = null
    this._mounted = {}
    const snapshot = readSnapshot(`trends:${days}`, TRENDS_SNAPSHOT_TTL_MS, this._viewLoginAt)
    this._hasLoadedOnce = Boolean(snapshot)
    this.setDateRange(days, {
      selectedDays: days, selectedDate: '', selectedBarInfo: null, loadError: '',
      loading: !snapshot, hasContent: !!snapshot, mounted: {}
    }, snapshot)
    return this.loadData({ silent: true, newRange: true })
  },

  disconnectCharts() {
    if (this._observer) this._observer.disconnect()
    this._observer = null
    this._mountQueue = null
  },

  mountSection(key) {
    this.mountSections([key])
  },

  mountSections(keys) {
    if (!this._isActive || this._visible === false || !this._viewModel) return
    const patch = {}
    for (const key of keys) {
      if (!SERIES[key] || this._mounted[key]) continue
      this._mounted[key] = true
      for (const field of SERIES[key]) patch[field] = this._viewModel[field]
    }
    if (!Object.keys(patch).length) return
    updateView(this, { ...patch, mounted: { ...this._mounted } })
    if (Object.keys(this._mounted).length === Object.keys(SERIES).length) this.disconnectCharts()
  },

  observeCharts() {
    if (!this._isActive || this._visible === false || this._observer || !this.data.hasContent) return
    if (Object.keys(this._mounted).length === Object.keys(SERIES).length) return
    try {
      const observer = wx.createIntersectionObserver(this, { observeAll: true, nativeMode: true })
      this._observer = observer
      observer.relativeToViewport({ bottom: 600 }).observe('.deferred-charts', result => {
        if (observer !== this._observer || result.intersectionRatio <= 0) return
        if (!result.id) return this.mountSections(Object.keys(SERIES))
        const key = result.id.replace('trend-', '')
        if (typeof wx.nextTick !== 'function') return this.mountSection(key)
        if (this._mountQueue) return this._mountQueue.add(key)
        const queue = this._mountQueue = new Set([key])
        wx.nextTick(() => {
          if (this._mountQueue !== queue || this._observer !== observer) return
          this._mountQueue = null
          this.mountSections(queue)
        })
      })
    } catch (error) {
      this.disconnectCharts()
      this.mountSections(Object.keys(SERIES))
    }
  },

  // 完整数据留在逻辑层。切换指标不触发请求，也不改写快照。
  nutritionView(cards = [], field = this.data.nutritionField, all = this.data.showAllNutrition) {
    const selected = cards.find(card => card.field === field) || cards[0]
    return {
      nutritionField: selected?.field || field,
      showAllNutrition: all,
      nutritionTrendCards: all || !selected ? cards : [selected]
    }
  },

  selectNutritionMetric(event) {
    const field = event.currentTarget.dataset.field
    const cards = this._viewModel?.nutritionTrendCards
    if (!cards?.length) return
    const all = field === 'all' && !this.data.showAllNutrition
    const selected = field === 'all' ? this.data.nutritionField : field
    if (all === this.data.showAllNutrition && selected === this.data.nutritionField) return
    updateView(this, { ...this.nutritionView(cards, selected, all), selectedDate: '', selectedBarInfo: null })
  },

  renderTrends(model, range = {}) {
    // 旧快照也可能包含整组占位日期。没有任何可绘制值时保留标题和锚点，
    // 不把横跨 30 天的空柱发送给视图，也不显示误导性的平均 0。
    const missing = {}
    const view = { ...model }
    for (const [key, fields] of Object.entries(SERIES)) {
      for (const field of fields) {
        if (model[field]?.some(point => !point.isEmpty)) continue
        missing[field] = true
        view[field] = []
      }
      if (fields.every(field => missing[field])) missing[key] = true
    }
    this._viewModel = view
    if (!this._mounted) this._mounted = {}
    if (typeof wx.createIntersectionObserver !== 'function') {
      for (const key of Object.keys(SERIES)) this._mounted[key] = true
    }
    const cards = model.nutritionTrendCards || []
    const patch = {
      ...view, ...range, missing, loading: false, hasContent: true, loadError: '',
      mounted: { ...this._mounted },
      ...this.nutritionView(cards),
      nutritionOptions: cards.map(({ field, label, average, unit }) => ({ field, label, average, unit }))
    }
    for (const key of Object.keys(SERIES)) {
      if (!this._mounted[key]) {
        for (const field of SERIES[key]) delete patch[field]
      }
    }
    updateView(this, patch, () => this.observeCharts())
  },

  onBarTap(event) {
    const { metric, date, value, unit = '' } = event.currentTarget.dataset || {}
    if (!date) return
    lightHaptic()
    const shortDate = String(date).slice(5).replace('-', '/')
    this.setData({
      selectedDate: date,
      selectedBarInfo: {
        metric: metric || '',
        text: value === '-' || value === '--' || value === '—' ? `${shortDate} · 暂无记录` : `${shortDate} · ${value}${unit}`
      }
    })
  },

  jumpToTrendSection(event) {
    const key = event.currentTarget.dataset.key
    if (!key || !this.data.hasContent) return
    const order = ['training', 'sleep', 'activity', 'recovery', 'nutrition']
    const limit = order.indexOf(key)
    if (limit >= 0) {
      this.mountSections(order.slice(0, limit + 1))
    } else {
      this.mountSection(key)
    }
    const scroll = () => wx.pageScrollTo({
      selector: `#trend-${key}`,
      offsetTop: -Math.round((wx.getWindowInfo?.().windowWidth || 375) * 174 / 750),
      duration: 220
    })
    if (typeof wx.nextTick === 'function') wx.nextTick(scroll)
    else scroll()
  },

  // 获取当前选定天数（默认7天）的日期列表
  getLast7Days() {
    const days = this.data.selectedDays || 7
    const today = formatLocalDate()
    if (this._dates?.length !== days || this._dates[days - 1] !== today) {
      this._dates = getRecentLocalDates(days)
      this._dayLabels = {}
    }
    return this._dates
  },

  /**
   * 分层加载趋势数据（优化版）
   * 使用缓存减少请求，保持原有数据处理逻辑
   */
  loadData(options = {}) {
    return loadView(this, `trends:${this.data.selectedDays || 7}`, options)
  },

  async performLoadData(options = {}) {
    const { silent = false, current } = options
    const shouldShowLoading = !this._hasLoadedOnce && !this.data.loading
    const days = this.data.selectedDays || 7

    if (shouldShowLoading) {
      this.setData({ loading: true, loadError: '' })
    }

    const trendDates = this.getLast7Days()
    const trendStartDate = trendDates[0]
    const trendEndDate = trendDates[trendDates.length - 1]

    try {
      // 优先使用单请求聚合 BFF（1 次请求替代原 16 个请求）
      let sleepGroupedRes = null
      let readinessRes = null
      let activityRes = null
      let stressRes = null
      let spo2Res = null
      let trainingRes = null
      let dashboardRes = null
      let overviewRes = null
      let nutritionWeeklyRes = null
      let heartrateRecords = null
      let nutritionTargets = null

      const bundle = await getTrendsBundle(days, !silent).catch(legacyFallback)
      if (!current()) return
      if (bundle) {
        // 请求缓存命中同一对象时，复用已计算的图表。刷新或失效后返回新对象。
        const cached = this._bundleViews?.get(bundle)
        if (cached && cached.days === days && cached.end === trendEndDate) {
          this._hasLoadedOnce = true
          this.renderTrends(cached.view)
          return
        }
        sleepGroupedRes = bundle.sleep_grouped || null
        readinessRes = bundle.readiness || null
        activityRes = bundle.activity || null
        stressRes = bundle.stress || null
        spo2Res = bundle.spo2 || null
        trainingRes = bundle.training || null
        dashboardRes = bundle.dashboard || null
        overviewRes = bundle.overview || null
        nutritionWeeklyRes = bundle.nutrition_weekly || {
          recorded_days: bundle.nutrition_recorded_days,
          expected_days: bundle.nutrition_expected_days
        }
        heartrateRecords = Array.isArray(bundle.heartrate_details) ? bundle.heartrate_details : []
        nutritionTargets = bundle.nutrition_targets || null
        if (nutritionTargets) {
          const app = getApp()
          if (app && app.globalData) app.globalData.nutritionTargets = nutritionTargets
        }
      } else {
        ;[sleepGroupedRes, readinessRes, activityRes, stressRes, spo2Res, trainingRes, dashboardRes, overviewRes, nutritionWeeklyRes] = await Promise.all([
          getOuraSleepGrouped(days).catch(() => null),
          getOuraReadiness(days).catch(() => null),
          getOuraActivity(days).catch(() => null),
          getOuraStress(days).catch(() => null),
          getOuraSpo2(days).catch(() => null),
          getTrainingTrends(days).catch(() => null),
          getDashboard().catch(() => null),
          getTrendsOverview(trendStartDate, trendEndDate).catch(() => null),
          days === 7 ? getNutritionWeekly().catch(() => null) : null
        ])
        if (!current()) return
        if (![sleepGroupedRes, readinessRes, activityRes, stressRes, spo2Res, trainingRes, overviewRes].some(Boolean)) {
          throw new Error('趋势数据暂时不可用')
        }
      }

      const trendsData = {
        sleep: this.transformSleepGroupedData(sleepGroupedRes?.records || [], dashboardRes),
        sleepDetail: this.extractSleepDetailFromGrouped(sleepGroupedRes?.records || []),
        readiness: this.transformReadinessData(readinessRes?.records || []),
        activity: this.transformActivityData(activityRes?.records || []),
        stress: this.transformStressData(stressRes?.records || []),
        spo2: this.transformSpo2Data(spo2Res?.records || []),
        training: this.transformTrainingData(trainingRes?.exercises || []),
        heartrate: heartrateRecords ? this.transformHeartrateData(heartrateRecords) : []
      }

      if (!current()) return
      const nutritionTrendCards = this.buildNutritionTrendCards(overviewRes?.nutrition, nutritionTargets)
      const nutritionRecordedDays = Number(bundle?.nutrition_recorded_days ?? nutritionWeeklyRes?.recorded_days ?? nutritionTrendCards.find(card => card.field === 'meals_count')?.recordedCount) || 0
      const nutritionExpectedDays = Number(bundle?.nutrition_expected_days ?? nutritionWeeklyRes?.expected_days) || days

      const viewPatch = this.processAndSetData(trendsData, {
        nutritionTrendCards,
        nutritionRecordedDays,
        nutritionExpectedDays
      })
      this._hasLoadedOnce = true
      if (bundle && viewPatch) {
        if (!this._bundleViews) this._bundleViews = new WeakMap()
        this._bundleViews.set(bundle, { days, end: trendEndDate, view: viewPatch })
      }
      if (viewPatch) writeSnapshot(`trends:${days}`, viewPatch, this._viewLoginAt)
      wx.setStorageSync('trendsLastRefresh', Date.now())

      if (heartrateRecords === null) {
        this.loadHeartrateTrendData(days, current)
      }

    } catch (error) {
      if (!current()) return
      updateView(this, {
        loading: false,
        loadError: this.data.hasContent ? '更新失败，已保留上次趋势' : '暂时无法加载此周期的趋势'
      })
    }
  },

  normalizeActivityMinutes(value) {
    const minutes = Number(value) || 0
    return Math.round(minutes > 1440 ? minutes / 60 : minutes)
  },

  normalizeNutritionSeries(values, field) {
    const dates = this.getLast7Days()
    if (!Array.isArray(values)) {
      return dates.map(date => ({ date, value: null }))
    }

    const recentValues = values.slice(-dates.length)
    const offset = Math.max(0, dates.length - recentValues.length)
    const valueByDate = {}
    recentValues.forEach((item, index) => {
      const isObject = item && typeof item === 'object'
      const rawValue = isObject ? (item.value ?? item[field]) : item
      const value = rawValue === null || rawValue === undefined ? null : Number(rawValue)
      const explicitDate = isObject ? (item.date || item.day || '') : ''
      const date = explicitDate ? String(explicitDate).slice(0, 10) : dates[offset + index]
      if (date) valueByDate[date] = Number.isFinite(value) ? value : null
    })

    return dates.map(date => ({
      date,
      value: Object.prototype.hasOwnProperty.call(valueByDate, date) ? valueByDate[date] : null
    }))
  },

  buildNutritionTrendCards(nutrition = {}, targets = null) {
    nutrition = nutrition || {}
    const definitions = [
      { field: 'calories', label: '热量', unit: 'kcal', decimals: 0, tone: 'calories', referenceMax: Number(targets?.calories) || 2000, scaleStep: 500 },
      { field: 'protein_g', label: '蛋白质', unit: 'g', decimals: 1, tone: 'protein', referenceMax: Number(targets?.protein_g) || 60, scaleStep: 20 },
      { field: 'carbs_g', label: '碳水', unit: 'g', decimals: 1, tone: 'carbs', referenceMax: Number(targets?.carbs_g) || 250, scaleStep: 50 },
      { field: 'fat_g', label: '脂肪', unit: 'g', decimals: 1, tone: 'fat', referenceMax: Number(targets?.fat_g) || 65, scaleStep: 20 },
      { field: 'meals_count', label: '记录餐数', unit: '餐', decimals: 0, tone: 'meals', referenceMax: 4, scaleStep: 1 }
    ]
    const mealSeries = this.normalizeNutritionSeries(nutrition.meals_count, 'meals_count')
    const hasMealMarkers = mealSeries.some(item => item.value !== null)
    const recordedDates = new Set(
      mealSeries.filter(item => item.value > 0).map(item => item.date)
    )
    const cards = definitions.map(definition => {
      const { field, label, unit, decimals, tone, referenceMax, scaleStep } = definition
      const series = field === 'meals_count'
        ? mealSeries
        : this.normalizeNutritionSeries(nutrition[field], field)
      const isRecordedPoint = item => {
        if (item.value === null) return false
        if (field === 'meals_count') return item.value > 0
        return hasMealMarkers ? recordedDates.has(item.date) : item.value > 0
      }
      const valid = series.filter(isRecordedPoint)
      const average = valid.length
        ? valid.reduce((sum, item) => sum + item.value, 0) / valid.length
        : null
      const maxValue = valid.length
        ? Math.max(...valid.map(item => item.value), 0)
        : 0
      const scaleMax = maxValue > referenceMax
        ? Math.ceil((maxValue * 1.08) / scaleStep) * scaleStep
        : referenceMax
      const averagePercent = average !== null && scaleMax > 0
        ? Math.min(100, Math.round((average / scaleMax) * 100))
        : 0
      const averageLineBottom = Math.round(64 + averagePercent * 1.46)
      return {
        field,
        label,
        unit,
        tone,
        recordedCount: valid.length,
        average: average === null ? '--' : average.toFixed(decimals),
        scaleMax,
        scaleLabel: `统一刻度 0–${scaleMax}${unit}`,
        averagePercent,
        averageLineBottom,
        hasAverage: average !== null,
        ariaLabel: `${label}近${this.data.selectedDays}日趋势，统一刻度0到${scaleMax}${unit}，${valid.length}个记录日，日均${average === null ? '暂无' : average.toFixed(decimals)}${unit}`,
        values: series.map(item => {
          const isEmpty = !isRecordedPoint(item)
          const percent = isEmpty || scaleMax <= 0 || item.value <= 0
            ? 0
            : Math.min(100, Math.round((item.value / scaleMax) * 100))
          return {
            date: item.date,
            isEmpty,
            percent,
            display: isEmpty ? '--' : item.value.toFixed(decimals),
            dayLabel: item.date ? `周${this.weekday(item.date)}` : '--',
            dateLabel: item.date ? item.date.slice(5).replace('-', '/') : '--'
          }
        })
      }
    })
    return cards.some(card => card.recordedCount > 0) ? cards : []
  },

  // 转换分组睡眠数据格式（支持主睡眠+午睡叠加）
  // dashboardRes 用于补充今天的睡眠评分（当 summary_score 为 null 时）
  transformSleepGroupedData(records, dashboardRes) {
    const today = formatLocalDate(new Date())
    // dashboard 中的睡眠评分（oura_yesterday 是昨晚的睡眠，对应今天的日期）
    const dashboardSleepScore = dashboardRes?.oura_yesterday?.sleep_score

    return records.map(r => {
      // 过滤有效睡眠片段（sleep_score_delta 不为 null 的才计入，与 Oura App 一致）
      const validSegments = r.segments?.filter(s =>
        s.sleep_type === 'long_sleep' || s.sleep_score_delta !== null
      ) || []

      // 找到主睡眠片段（long_sleep类型）
      const mainSleep = validSegments.find(s => s.sleep_type === 'long_sleep')
      // 找到所有有效午休片段（非long_sleep类型）
      const napSegments = validSegments.filter(s => s.sleep_type !== 'long_sleep')

      // 计算午睡增量（summary_score - base_score）
      const napScoreBoost = r.summary_score - r.base_score

      // 计算有效片段的总时长（秒）
      const validTotalDuration = validSegments.reduce((sum, s) => sum + (s.total_sleep_duration || 0), 0)

      // 主睡眠时长
      const mainDuration = mainSleep?.total_sleep_duration || 0
      // 午睡时长
      const napDuration = validTotalDuration - mainDuration

      // 主睡眠的深睡眠和REM（秒转分钟）
      const mainDeepMin = Math.round((mainSleep?.deep_sleep_duration || 0) / 60)
      const mainRemMin = Math.round((mainSleep?.rem_sleep_duration || 0) / 60)

      // 计算有效午休的深睡眠和REM总和（秒转分钟）
      const napDeepSec = napSegments.reduce((sum, s) => sum + (s.deep_sleep_duration || 0), 0)
      const napRemSec = napSegments.reduce((sum, s) => sum + (s.rem_sleep_duration || 0), 0)
      const napDeepMin = Math.round(napDeepSec / 60)
      const napRemMin = Math.round(napRemSec / 60)

      // 睡眠评分：优先使用 summary_score，今天的数据回退到 dashboard 的 sleep_score
      let score = r.summary_score
      let baseScore = r.base_score
      if (score == null && r.day === today && dashboardSleepScore != null) {
        score = dashboardSleepScore
        // 趋势图使用 baseScore，也需要设置
        baseScore = dashboardSleepScore
      }

      return {
        date: r.day,
        // 评分数据（今天可能从 dashboard 获取）
        score: score,
        baseScore: baseScore,
        napScoreBoost: napScoreBoost > 0 ? napScoreBoost : 0,
        // 时长数据（小时）- 使用有效片段总时长
        total_hours: (validTotalDuration / 3600).toFixed(1),
        mainSleepHours: (mainDuration / 3600).toFixed(1),
        napHours: napDuration > 0 ? (napDuration / 3600).toFixed(1) : 0,
        // 深睡眠数据（分钟）- 支持叠加
        mainDeepMin: mainDeepMin,
        napDeepMin: napDeepMin,
        deep_min: mainDeepMin + napDeepMin, // 总计（兼容旧逻辑）
        // REM数据（分钟）- 支持叠加
        mainRemMin: mainRemMin,
        napRemMin: napRemMin,
        rem_min: mainRemMin + napRemMin, // 总计（兼容旧逻辑）
        // 是否有午睡（使用有效片段数）
        hasNap: validSegments.length > 1
      }
    }).sort((a, b) => a.date.localeCompare(b.date))
  },

  // 转换睡眠数据格式（旧版，保留兼容）
  transformSleepData(records) {
    return records.map(r => ({
      date: r.day,
      score: r.score,
      total_hours: ((r.total_sleep_duration || 0) / 3600).toFixed(1),
      deep_min: Math.round((r.deep_sleep_duration || 0) / 60),
      rem_min: Math.round((r.rem_sleep_duration || 0) / 60)
    })).sort((a, b) => a.date.localeCompare(b.date))
  },

  // 转换详细睡眠数据格式（提取HRV、静息心率、呼吸频率）
  // 注意：同一天可能有多条记录（主睡眠+午睡），需按日期聚合取主睡眠值
  transformSleepDetailData(records) {
    // 按日期分组，优先取 long_sleep 类型的数据
    const dailyMap = {}
    records.forEach(r => {
      const date = r.day
      if (!date) return
      // 优先保留主睡眠（long_sleep）的数据
      if (!dailyMap[date] || r.sleep_type === 'long_sleep') {
        dailyMap[date] = {
          date: date,
          hrv: r.average_hrv || null,  // 实际HRV毫秒值
          rhr: r.lowest_heart_rate || null,  // 实际静息心率（睡眠最低心率，单位bpm）
          breath: r.average_breath || null  // 呼吸频率（次/分钟）
        }
      }
    })
    return Object.values(dailyMap).sort((a, b) => a.date.localeCompare(b.date))
  },

  // 从分组睡眠数据中提取HRV/静息心率/呼吸频率（替代独立的 sleep detail API）
  extractSleepDetailFromGrouped(records) {
    const dailyMap = {}
    records.forEach(r => {
      if (!r.day || !r.segments) return
      // 优先取主睡眠（long_sleep）的数据
      const mainSleep = r.segments.find(s => s.sleep_type === 'long_sleep') || r.segments[0]
      if (mainSleep) {
        dailyMap[r.day] = {
          date: r.day,
          hrv: mainSleep.average_hrv || null,
          rhr: mainSleep.lowest_heart_rate || null,
          breath: mainSleep.average_breath || null
        }
      }
    })
    return Object.values(dailyMap).sort((a, b) => a.date.localeCompare(b.date))
  },

  // 转换准备度数据格式（支持午睡增量）
  // 注意：hrv_balance 和 resting_heart_rate 是贡献度评分(0-100)，不是实际值
  // 实际 HRV 和静息心率从 sleep API 获取
  transformReadinessData(records) {
    return records.map(r => ({
      date: r.day,
      score: r.score,
      baseScore: r.base_score || r.score,
      napBoost: r.nap_boost || 0,
      hasNap: (r.nap_boost || 0) > 0
    })).sort((a, b) => a.date.localeCompare(b.date))
  },

  // 转换活动数据格式
  transformActivityData(records) {
    return records.map(r => ({
      date: r.day,
      score: r.score,
      steps: r.steps,
      sedentary_min: this.normalizeActivityMinutes(r.sedentary_min ?? r.sedentary_time)
    })).sort((a, b) => a.date.localeCompare(b.date))
  },

  // 转换压力数据格式
  transformStressData(records) {
    return records.map(r => ({
      date: r.day,
      stressed_min: r.stressed_minutes || 0,
      restored_min: r.restored_minutes || 0
    })).sort((a, b) => a.date.localeCompare(b.date))
  },

  // 转换血氧SpO2数据格式（来自独立API /api/v1/oura/spo2）
  transformSpo2Data(records) {
    return records.map(r => ({
      date: r.day,
      // Oura SpO2 API返回的字段：spo2_percentage（直接是数值，如97.63）
      spo2: r.spo2_percentage || null
    })).sort((a, b) => a.date.localeCompare(b.date))
  },

  // 转换心率详情数据格式（提取最低心率出现位置百分比）
  transformHeartrateData(records) {
    if (!records || !Array.isArray(records)) return []

    return records.map(r => ({
      date: r.day,
      // 最低心率出现位置百分比（0-100，越低越好表示在前半夜出现）
      hr_position: r.sleep_progress_percent || null,
      // 恢复质量
      recovery_quality: r.recovery_quality || null,
      // 最低心率值
      lowest_hr: r.lowest_hr || null
    })).sort((a, b) => a.date.localeCompare(b.date))
  },

  // 转换训练数据格式（按日期聚合）
  transformTrainingData(exercises) {
    // 按日期分组聚合
    const dailyMap = {}
    exercises.forEach(e => {
      const date = e.start_time?.split('T')[0]
      if (!date) return
      if (!dailyMap[date]) {
        dailyMap[date] = {
          date,
          fat_burn: 0,
          zone2_min: 0,
          hi_min: 0,  // Zone4+Zone5 高强度分钟数
          calories: 0,
          // 累计各zone秒数用于精确计算脂肪燃烧
          zone1_sec: 0, zone2_sec: 0, zone3_sec: 0, zone4_sec: 0, zone5_sec: 0
        }
      }
      dailyMap[date].zone2_min += e.zone2_min || 0
      dailyMap[date].calories += e.calories || 0
      dailyMap[date].zone1_sec += e.zone1_sec || 0
      dailyMap[date].zone2_sec += e.zone2_sec || 0
      dailyMap[date].zone3_sec += e.zone3_sec || 0
      dailyMap[date].zone4_sec += e.zone4_sec || 0
      dailyMap[date].zone5_sec += e.zone5_sec || 0
    })

    // 计算每日脂肪燃烧克数和高强度分钟数
    Object.values(dailyMap).forEach(day => {
      day.fat_burn = this.calculateFatBurn(
        day.calories,
        day.zone1_sec, day.zone2_sec, day.zone3_sec, day.zone4_sec, day.zone5_sec
      )
      // Zone4+Zone5 高强度分钟数
      day.hi_min = Math.round((day.zone4_sec + day.zone5_sec) / 60)
    })

    return Object.values(dailyMap).sort((a, b) => a.date.localeCompare(b.date))
  },

  /**
   * 计算脂肪燃烧克数（基于Polar/运动生理学方法）
   * 各Zone脂肪供能比例：Zone1=85%, Zone2=65%, Zone3=45%, Zone4=25%, Zone5=10%
   * 1克脂肪产生约7.7千卡能量
   */
  calculateFatBurn(calories, zone1Sec, zone2Sec, zone3Sec, zone4Sec, zone5Sec) {
    const totalZoneSec = zone1Sec + zone2Sec + zone3Sec + zone4Sec + zone5Sec
    if (!calories || calories <= 0 || totalZoneSec <= 0) return 0

    const weightedFatRatio = (
      zone1Sec * 0.85 + zone2Sec * 0.65 + zone3Sec * 0.45 + zone4Sec * 0.25 + zone5Sec * 0.10
    ) / totalZoneSec

    return Math.round((calories * weightedFatRatio) / 7.7)
  },

  processAndSetData(data, extraPatch = {}) {
    // 处理 Polar 训练数据
    const trainingDays = indexByDay(data.training || [])
    const fatBurnResult = this.processMetric(trainingDays, 'fat_burn')
    const zone2Result = this.processMetric(trainingDays, 'zone2_min')
    const caloriesResult = this.processMetric(trainingDays, 'calories')

    // 处理 Oura 睡眠数据（使用叠加方式显示主睡眠+午睡）
    const sleepDays = indexByDay(data.sleep || [])
    const sleepScoreResult = this.processStackedMetric(sleepDays, 'baseScore', 'napScoreBoost')
    const totalSleepResult = this.processStackedMetric(sleepDays, 'mainSleepHours', 'napHours', 1)
    const deepSleepResult = this.processStackedMetric(sleepDays, 'mainDeepMin', 'napDeepMin')
    const remSleepResult = this.processStackedMetric(sleepDays, 'mainRemMin', 'napRemMin')

    // 血氧SpO2从独立API获取
    const spo2Days = indexByDay(data.spo2 || [])
    const spo2Result = this.processMetric(spo2Days, 'spo2', 1)

    // 处理 Oura 准备度数据（使用叠加方式显示基础分+午睡加分）
    const readinessDays = indexByDay(data.readiness || [])
    const readinessResult = this.processStackedMetric(readinessDays, 'baseScore', 'napBoost')

    // HRV、静息心率、呼吸频率从详细睡眠数据获取
    // 注意：readiness API 的 resting_heart_rate 是贡献度评分(0-100)，不是实际心率
    // 实际静息心率使用 sleep API 的 lowest_heart_rate（睡眠期间最低心率）
    const sleepDetailDays = indexByDay(data.sleepDetail || [])
    const hrvResult = this.processMetric(sleepDetailDays, 'hrv')
    const rhrResult = this.processMetric(sleepDetailDays, 'rhr')  // 实际静息心率 bpm
    const breathResult = this.processMetric(sleepDetailDays, 'breath', 1)

    // 处理 Oura 活动数据
    const activityDays = indexByDay(data.activity || [])
    const activityScoreResult = this.processMetric(activityDays, 'score')
    const stepsResult = this.processMetric(activityDays, 'steps')
    const sedentaryResult = this.processMetric(activityDays, 'sedentary_min')

    // 处理 Oura 压力数据
    const stressDays = indexByDay(data.stress || [])
    const stressedResult = this.processMetric(stressDays, 'stressed_min')
    const restoredResult = this.processMetric(stressDays, 'restored_min')

    // 处理 Oura 心率位置数据（最低心率出现的睡眠进度百分比）
    const heartrateDays = data.heartrate || []
    const hrPositionResult = heartrateDays.length > 0 ? this.processHrPositionMetric(heartrateDays) : null

    const patch = {
      // Polar 训练数据
      fatBurnData: fatBurnResult.data,
      avgFatBurn: fatBurnResult.avg,
      fatBurnAvgPercent: fatBurnResult.avgPercent,
      fatBurnLabelBelow: fatBurnResult.avgLabelBelow,
      zone2Data: zone2Result.data,
      avgZone2: zone2Result.avg,
      zone2AvgPercent: zone2Result.avgPercent,
      zone2LabelBelow: zone2Result.avgLabelBelow,
      caloriesData: caloriesResult.data,
      avgCalories: caloriesResult.avg,
      caloriesAvgPercent: caloriesResult.avgPercent,
      caloriesLabelBelow: caloriesResult.avgLabelBelow,

      // Oura 睡眠数据
      sleepScoreData: sleepScoreResult.data,
      avgSleepScore: sleepScoreResult.avg,
      sleepScoreAvgPercent: sleepScoreResult.avgPercent,
      sleepScoreLabelBelow: sleepScoreResult.avgLabelBelow,
      totalSleepData: totalSleepResult.data,
      avgTotalSleep: totalSleepResult.avg,
      totalSleepAvgPercent: totalSleepResult.avgPercent,
      totalSleepLabelBelow: totalSleepResult.avgLabelBelow,
      deepSleepData: deepSleepResult.data,
      avgDeepSleep: deepSleepResult.avg,
      deepSleepAvgPercent: deepSleepResult.avgPercent,
      deepSleepLabelBelow: deepSleepResult.avgLabelBelow,
      remSleepData: remSleepResult.data,
      avgRemSleep: remSleepResult.avg,
      remSleepAvgPercent: remSleepResult.avgPercent,
      remSleepLabelBelow: remSleepResult.avgLabelBelow,

      // Oura 准备度/恢复数据
      readinessData: readinessResult.data,
      avgReadiness: readinessResult.avg,
      readinessAvgPercent: readinessResult.avgPercent,
      readinessLabelBelow: readinessResult.avgLabelBelow,
      hrvData: hrvResult.data,
      avgHrv: hrvResult.avg,
      hrvAvgPercent: hrvResult.avgPercent,
      hrvLabelBelow: hrvResult.avgLabelBelow,
      rhrData: rhrResult.data,
      avgRhr: rhrResult.avg,
      rhrAvgPercent: rhrResult.avgPercent,
      rhrLabelBelow: rhrResult.avgLabelBelow,

      // Oura 活动数据
      activityScoreData: activityScoreResult.data,
      avgActivityScore: activityScoreResult.avg,
      activityScoreAvgPercent: activityScoreResult.avgPercent,
      activityScoreLabelBelow: activityScoreResult.avgLabelBelow,
      stepsData: stepsResult.data,
      avgSteps: stepsResult.avg,
      stepsAvgPercent: stepsResult.avgPercent,
      stepsLabelBelow: stepsResult.avgLabelBelow,
      sedentaryData: sedentaryResult.data,
      avgSedentary: sedentaryResult.avg,
      sedentaryAvgPercent: sedentaryResult.avgPercent,
      sedentaryLabelBelow: sedentaryResult.avgLabelBelow,
      spo2Data: spo2Result.data,
      avgSpo2: spo2Result.avg,
      spo2AvgPercent: spo2Result.avgPercent,
      spo2LabelBelow: spo2Result.avgLabelBelow,
      breathData: breathResult.data,
      avgBreath: breathResult.avg,
      breathAvgPercent: breathResult.avgPercent,
      breathLabelBelow: breathResult.avgLabelBelow,

      // Oura 压力数据
      stressedData: stressedResult.data,
      avgStressed: stressedResult.avg,
      stressedAvgPercent: stressedResult.avgPercent,
      stressedLabelBelow: stressedResult.avgLabelBelow,
      restoredData: restoredResult.data,
      avgRestored: restoredResult.avg,
      restoredAvgPercent: restoredResult.avgPercent,
      restoredLabelBelow: restoredResult.avgLabelBelow,

      // Oura 心率恢复数据
      hrPositionData: hrPositionResult?.data || [],
      avgHrPosition: hrPositionResult?.avg ?? 0,
      hrPositionAvgPercent: hrPositionResult?.avgPercent ?? 0,
      hrPositionLabelBelow: !!hrPositionResult?.avgLabelBelow,

      ...extraPatch,
      loading: false
    }
    this.renderTrends(patch)
    return this._viewModel
  },

  async loadHeartrateTrendData(days, current) {
    try {
      const records = await getOuraHeartrateDetails(days)
      if (!current() || !records.length) return
      const result = this.processHrPositionMetric(this.transformHeartrateData(records))
      const model = {
        ...this._viewModel,
        hrPositionData: result.data,
        avgHrPosition: result.avg,
        hrPositionAvgPercent: result.avgPercent,
        hrPositionLabelBelow: result.avgLabelBelow
      }
      this.renderTrends(model)
      writeSnapshot(`trends:${days}`, this._viewModel, this._viewLoginAt)
    } catch (error) {
      console.warn('心率详情获取失败:', error.code)
    }
  },

  /**
   * 处理叠加指标的数据（支持主值+增量值的叠加柱状图）
   * @param {Array} days 每日数据数组
   * @param {String} baseField 基础值字段名
   * @param {String} boostField 增量值字段名
   * @param {Number} decimals 小数位数（默认0）
   * @returns {Object} { data: Array, avg: Number, avgPercent: Number }
   */
  processStackedMetric(days, baseField, boostField, decimals = 0) {
    const last7Days = this.getLast7Days()

    const dataMap = indexByDay(days)
    const rawData = last7Days.map(date => {
      const item = dataMap[date]
      if (item?.[baseField] == null) return { base: null, boost: 0, total: null }
      const base = Number(item[baseField])
      const boost = Number(item[boostField]) || 0
      return { base, boost, total: base + boost }
    })

    // 计算平均值（使用总值，排除null和0）
    const validTotals = rawData.filter(d => d.total !== null && d.total > 0).map(d => d.total)
    const avg = validTotals.length > 0
      ? validTotals.reduce((a, b) => a + b, 0) / validTotals.length
      : 0

    // 计算最大值用于百分比
    const maxValue = Math.max(...rawData.map(d => d.total || 0), 1)

    // 计算均值百分比
    const avgPercent = Math.round((avg / maxValue) * 100)

    // 生成图表数据
    const data = last7Days.map((date, index) => {
      const item = rawData[index]
      const isEmpty = item.total === null || item.total === 0
      const basePercent = isEmpty ? 0 : Math.round((item.base / maxValue) * 100)
      const boostPercent = isEmpty ? 0 : Math.round((item.boost / maxValue) * 100)
      const totalPercent = isEmpty ? 0 : Math.max(basePercent + boostPercent, 15)

      return {
        date: date,
        dayLabel: this.getDayLabel(date),
        // 总值（显示用）
        value: isEmpty ? '-' : (decimals > 0 ? item.total.toFixed(decimals) : Math.round(item.total)),
        // 基础值
        baseValue: isEmpty ? 0 : (decimals > 0 ? item.base.toFixed(decimals) : Math.round(item.base)),
        basePercent: isEmpty ? 0 : Math.max(basePercent, 10),
        // 增量值
        boostValue: item.boost > 0 ? (decimals > 0 ? item.boost.toFixed(decimals) : Math.round(item.boost)) : 0,
        boostPercent: boostPercent,
        // 是否有增量（午睡）
        hasBoost: item.boost > 0,
        // 总百分比
        percent: totalPercent,
        isEmpty: isEmpty
      }
    })

    const avgLabelBelow = avgPercent > 50

    return {
      data,
      avg: decimals > 0 ? avg.toFixed(decimals) : Math.round(avg),
      avgPercent: avgPercent,
      avgLabelBelow: avgLabelBelow
    }
  },

  /**
   * 处理单个指标的数据
   * @param {Array} days 每日数据数组
   * @param {String} field 字段名
   * @param {Number} decimals 小数位数（默认0）
   * @returns {Object} { data: Array, avg: Number, avgPercent: Number }
   */
  processMetric(days, field, decimals = 0) {
    const last7Days = this.getLast7Days()
    const dataMap = indexByDay(days)
    let count = 0
    let sum = 0
    let maxValue = 1
    const rawValues = last7Days.map(date => {
      const raw = dataMap[date]?.[field]
      const value = raw == null ? null : Number(raw)
      if (!Number.isFinite(value)) return null
      if (value > 0) {
        sum += value
        count++
        if (value > maxValue) maxValue = value
      }
      return value
    })
    const avg = count ? sum / count : 0

    // 计算均值在图表中的百分比位置
    const avgPercent = Math.round((avg / maxValue) * 100)

    // 生成图表数据（固定7天）
    const data = last7Days.map((date, index) => {
      const rawValue = rawValues[index]
      const isEmpty = rawValue === null || rawValue === 0
      const value = isEmpty ? 0 : rawValue
      const percent = Math.round((value / maxValue) * 100)

      return {
        date: date,
        dayLabel: this.getDayLabel(date),
        value: isEmpty ? '-' : (decimals > 0 ? Number(value).toFixed(decimals) : Math.round(value)),
        percent: isEmpty ? 0 : Math.max(percent, 15), // 空数据用0，有数据最小15%
        isEmpty: isEmpty // 标记是否为空数据
      }
    })

    // 智能判断标签位置：均值在上半部分时标签在下方，否则在上方
    const avgLabelBelow = avgPercent > 50

    return {
      data,
      avg: decimals > 0 ? avg.toFixed(decimals) : Math.round(avg),
      avgPercent: avgPercent,
      avgLabelBelow: avgLabelBelow
    }
  },

  /**
   * 处理心率位置百分比数据（特殊：值越低越好，颜色动态变化）
   * @param {Array} days 每日数据数组
   * @returns {Object} { data: Array, avg: Number, avgPercent: Number }
   */
  processHrPositionMetric(days) {
    const last7Days = this.getLast7Days()

    // 创建日期到数据的映射
    const dataMap = {}
    days.forEach(day => {
      dataMap[day.date] = {
        position: day.hr_position,
        quality: day.recovery_quality
      }
    })

    // 提取7天的值
    const rawValues = last7Days.map(date => {
      const item = dataMap[date]
      return item && item.position !== null && item.position !== undefined
        ? { value: Number(item.position), quality: item.quality }
        : null
    })

    // 计算平均值（排除null）
    const validValues = rawValues.filter(v => v !== null).map(v => v.value)
    const avg = validValues.length > 0
      ? validValues.reduce((a, b) => a + b, 0) / validValues.length
      : 0

    // 对于百分比，最大值固定100
    const maxValue = 100
    const avgPercent = Math.round((avg / maxValue) * 100)

    // 生成图表数据
    const data = last7Days.map((date, index) => {
      const rawItem = rawValues[index]
      const isEmpty = rawItem === null
      const value = isEmpty ? 0 : rawItem.value
      const quality = isEmpty ? null : rawItem.quality
      const percent = Math.round((value / maxValue) * 100)

      // 颜色：<=50%为绿色（理想），>50%为橙色（次优）
      const colorClass = value <= 50 ? 'green' : 'orange'

      return {
        date: date,
        dayLabel: this.getDayLabel(date),
        value: isEmpty ? '-' : Math.round(value),
        percent: isEmpty ? 0 : Math.max(percent, 15),
        isEmpty: isEmpty,
        colorClass: colorClass,
        quality: quality === 'optimal' ? '理想' : (quality === 'suboptimal' ? '次优' : '')
      }
    })

    // 均值标签位置
    const avgLabelBelow = avgPercent > 50

    return {
      data,
      avg: Math.round(avg),
      avgPercent: avgPercent,
      avgLabelBelow: avgLabelBelow
    }
  },

  /**
   * 获取星期几标签（使用 iOS 安全的本地日期解析，避免 UTC 偏移导致星期错位）
   */
  getDayLabel(dateStr) {
    return this.data.selectedDays > 7 ? dateStr.slice(5).replace('-', '/') : this.weekday(dateStr)
  },

  weekday(dateStr) {
    if (!dateStr) return '-'

    if (!this._dayLabels) this._dayLabels = {}
    if (this._dayLabels[dateStr]) return this._dayLabels[dateStr]
    const date = parseSafeDate(dateStr)
    if (!date || Number.isNaN(date.getTime())) return '-'
    const dayLabels = ['日', '一', '二', '三', '四', '五', '六']
    const label = dayLabels[date.getDay()]
    this._dayLabels[dateStr] = label
    return label
  }
})
