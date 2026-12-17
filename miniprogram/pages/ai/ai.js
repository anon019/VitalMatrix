const { updateView, loadWithSnapshot, lightHaptic } = require('../../utils/view-state.js')
const {
  getTodayRecommendation,
  regenerateRecommendation,
  invalidateAICache,
  clearCache,
  chatWithAI
} = require('../../utils/request.js')
const { formatLocalDate, parseSafeDate } = require('../../utils/date.js')
const { writeSnapshot } = require('../../utils/swr-cache.js')
const { showPageAuthFailure, retryPageAuthentication, resumePage, needsRefresh, loadView } = require('../../utils/page-auth.js')

const AI_SNAPSHOT_KEY = 'ai:today'
const THINKING_STAGES = ['读取今日饮食与睡眠', '结合恢复状态分析', '生成今日行动建议']

// 只渲染文本和强调标记，保留段落与列表，不把模型输出当作 HTML。
function replyLines(content) {
  return content.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => ({
    heading: /^#{1,6}\s/.test(line),
    parts: line.replace(/^#{1,6}\s+/, '').replace(/^[-*]\s+/, '• ')
      .split(/(\*\*[^*]+\*\*)/).filter(Boolean)
      .map(part => part.startsWith('**') && part.endsWith('**')
        ? { text: part.slice(2, -2), bold: true } : { text: part })
  }))
}

// 首屏给每一类留出位置，展开后仍显示完整原文。
function previewText(text, limit) {
  const chars = Array.from(String(text || '').trim())
  return chars.length > limit ? chars.slice(0, limit).join('') + '…' : ''
}

function markAIRefresh() {
  try { wx.setStorageSync('aiLastRefresh', Date.now()) } catch (error) {
    // 存储空间不足时，也不能让旧聚合覆盖本次获取的建议。
    clearCache('/api/v1/dashboard/today-bundle')
  }
}

function actionCards(sections = []) {
  return sections.map(section => ({
    ...section, preview: previewText(section.items?.[0]?.text, 42)
  }))
}

const SECTION_DEFINITIONS = [
  {
    key: 'nutrition',
    order: '01',
    title: '饮食',
    keywords: ['饮食', '营养', '早餐', '午餐', '晚餐', '加餐', '热量', '蛋白', '碳水', '脂肪', '蔬菜', '水分', '补水']
  },
  {
    key: 'recovery',
    order: '02',
    title: '睡眠恢复',
    keywords: ['睡眠', '恢复', 'hrv', '静息', '压力', '疲劳', '休息', '就寝', '起床']
  },
  {
    key: 'activity',
    order: '03',
    title: '活动训练',
    keywords: ['活动', '训练', '运动', '步数', '心率', 'zone', '跑步', '有氧', '力量', '拉伸']
  }
]

Page({
  data: {
    loading: true,
    authError: '',
    regenerating: false,
    thinkingStage: '',
    completenessOpen: false,
    availableCount: 0,
    expanded: {},
    quickPrompts: ['今晚适合几点睡？', '今天适合什么训练强度？', '下一餐怎么搭配更均衡？'],
    chatMessages: [],
    chatSending: false,
    chatError: '',
    loadError: '',
    todayDate: '',
    dataDate: '',
    isDataToday: true,
    requestedDate: '',
    sourceDate: '',
    isStale: false,
    promptVersion: '',
    dataCompleteness: [],
    summary: '',
    summaryPreview: '',
    aiProvider: '',
    aiModel: '',
    generatedTime: '',
    recommendationSections: [],
    knowledgeSections: []
  },

  onLoad() {
    this._isActive = true
    this._hasShownOnce = false
    return loadWithSnapshot(this, AI_SNAPSHOT_KEY, snapshot => {
      this.setDates(snapshot ? {
        ...snapshot, loading: false,
        summaryPreview: previewText(snapshot.summary, 60),
        recommendationSections: actionCards(snapshot.recommendationSections),
        availableCount: (snapshot.dataCompleteness || []).filter(item => item.available).length
      } : {})
    }, () => this.loadData({ silent: true }))
  },

  onUnload() {
    this._isActive = false
    this.stopThinking()
  },

  onHide() { this._visible = false },

  onShow() {
    this._visible = true
    if (!this._hasShownOnce) {
      this._hasShownOnce = true
      return
    }

    if (this.onLoginSuccess()) return
    const lastRefresh = this._lastRefresh
    const app = getApp()
    if (app.globalData.isLoggedIn && (!lastRefresh || needsRefresh(this) || this.data.loadError || formatLocalDate(lastRefresh) !== formatLocalDate() || Date.now() - lastRefresh > 15 * 60 * 1000)) {
      this.loadData({ silent: true })
    }
  },

  onLoginSuccess() {
    if (!resumePage(this)) return false
    this.loadData({ silent: true })
    return true
  },

  resetSessionState() {
    this._today = ''
    this.stopThinking()
    this._chatDraft = ''
    this._chatRequest = null
  },

  onAuthFailure(error) {
    showPageAuthFailure(this, error)
  },

  retryAuthentication() {
    return retryPageAuthentication(this, () => this.loadData({ silent: true }))
  },

  onPullDownRefresh() {
    if (this.data.authError) return this.retryAuthentication().finally(() => wx.stopPullDownRefresh())
    const app = getApp()
    if (!app.globalData.isLoggedIn || app.globalData.isLoggingIn) {
      wx.stopPullDownRefresh()
      wx.showToast({ title: '正在登录，请稍后', icon: 'none' })
      return
    }

    this.loadData({ silent: false }).finally(() => wx.stopPullDownRefresh())
  },

  setDates(patch = {}) {
    const today = new Date()
    this._today = formatLocalDate(today)
    const weekDays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
    this.setData({
      ...patch,
      todayDate: `${String(today.getMonth() + 1).padStart(2, '0')}月${String(today.getDate()).padStart(2, '0')}日 ${weekDays[today.getDay()]}`
    })
  },

  loadData(options = {}) {
    return loadView(this, AI_SNAPSHOT_KEY, options)
  },

  async performLoadData({ silent = false, completed, current = () => this._isActive } = {}) {
    const shouldShowLoading = !this._hasLoadedOnce && !this.data.loading
    if (shouldShowLoading) this.setData({ loading: true, loadError: '' })

    try {
      const today = new Date()
      const todayStr = formatLocalDate(today)
      if (this._today !== todayStr) {
        this.setDates()
        this._hasLoadedOnce = false
        updateView(this, { loading: true, generatedTime: '', expanded: {}, completenessOpen: false, summary: '', recommendationSections: [], knowledgeSections: [], dataCompleteness: [], isStale: false })
      }
      const recommendation = completed || await getTodayRecommendation(!silent)
      if (!current()) return false
      if (formatLocalDate() !== todayStr) return this.performLoadData({ silent, current })
      const view = this.buildRecommendationView(recommendation || {})
      if (!recommendation || !(recommendation.summary || view.recommendationSections.length || view.knowledgeSections.length)) {
        throw new Error('AI 建议暂时不可用，请稍后重试')
      }
      const sourceDate = recommendation.source_date || recommendation.requested_date || todayStr
      const isStale = recommendation.is_stale === true || Boolean(sourceDate && sourceDate !== todayStr)
      const metadata = recommendation.generation_metadata || {}
      const dataCompleteness = this.buildDataCompleteness(metadata.data_completeness)
      const viewPatch = {
        summary: recommendation.summary || '',
        summaryPreview: previewText(recommendation.summary, 60),
        aiProvider: recommendation.provider || '',
        aiModel: recommendation.model || '',
        generatedTime: this.formatGeneratedTime(recommendation.created_at),
        dataDate: this.formatDateDisplay(sourceDate),
        isDataToday: !isStale,
        requestedDate: recommendation.requested_date || todayStr,
        sourceDate,
        isStale,
        promptVersion: metadata.prompt_version || '',
        dataCompleteness,
        availableCount: dataCompleteness.filter(item => item.available).length,
        recommendationSections: actionCards(view.recommendationSections),
        knowledgeSections: view.knowledgeSections
      }
      updateView(this, {
        ...viewPatch,
        loading: false,
        loadError: ''
      })
      this._hasLoadedOnce = true
      writeSnapshot(AI_SNAPSHOT_KEY, viewPatch, this._viewLoginAt)
      this._lastRefresh = Date.now()
      if (!silent) markAIRefresh()

      if (!silent) wx.showToast({ title: '已更新', icon: 'success' })
      return true
    } catch (error) {
      if (!current()) return false
      this.setData({
        loading: false,
        loadError: error.message || 'AI 建议暂时不可用，请稍后重试'
      })
      return false
    }
  },

  buildDataCompleteness(source = {}) {
    source = source || {}
    const definitions = [
      ['饮食记录天数', source.nutrition_recorded_days ?? source.recorded_days, '天'],
      ['最近餐食', source.nutrition_recent_meals ?? source.recent_meals_count ?? source.recent_meals, '餐'],
      ['睡眠', source.has_sleep ?? source.sleep_available ?? source.sleep, 'boolean'],
      ['准备度', source.has_readiness ?? source.readiness_available ?? source.readiness, 'boolean'],
      ['活动', source.has_activity ?? source.activity_available ?? source.activity, 'boolean'],
      ['训练', source.has_training ?? source.training_available ?? source.training, 'boolean']
    ]
    return definitions
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([label, value, unit]) => ({
        label,
        value: unit === 'boolean' ? (value ? '已纳入' : '暂无') : `${value}${unit}`,
        available: unit === 'boolean' ? Boolean(value) : Number(value) > 0
      }))
  },

  getSourceItems(source) {
    if (!source) return []
    if (Array.isArray(source)) return source
    if (Array.isArray(source.items)) return source.items
    if (Array.isArray(source.recommendations)) return source.recommendations
    return []
  },

  normalizeItem(item, sourceLabel = '') {
    if (!item) return { text: '' }
    if (typeof item === 'string') return { label: sourceLabel, text: item }
    return {
      label: item.label || item.title || sourceLabel,
      text: item.text || item.content || item.suggestion || item.description || ''
    }
  },

  buildRecommendationView(data) {
    const explicitSources = {
      nutrition: data.nutrition || data.diet || data.dietary_recommendations || data.today_recommendation?.nutrition,
      recovery: data.sleep_recovery || data.recovery || data.today_recommendation?.sleep_recovery,
      activity: data.activity_training || data.activity || data.training || data.today_recommendation?.activity_training
    }
    const buckets = { nutrition: [], recovery: [], activity: [] }

    SECTION_DEFINITIONS.forEach(definition => {
      buckets[definition.key] = this.getSourceItems(explicitSources[definition.key])
        .map(item => this.normalizeItem(item))
        .filter(item => item.text)
    })

    const legacyItems = [
      ...this.getSourceItems(data.today_recommendation).map(item => this.normalizeItem(item)),
      ...this.getSourceItems(data.yesterday_review).map(item => this.normalizeItem(item, '昨日回顾'))
    ]

    legacyItems.forEach(item => {
      if (!item.text) return
      const haystack = `${item.label} ${item.text}`.toLowerCase()
      const match = SECTION_DEFINITIONS.find(definition =>
        definition.keywords.some(keyword => haystack.includes(keyword))
      )
      const targetKey = match?.key || 'activity'
      const isDuplicate = buckets[targetKey].some(existing => existing.text === item.text)
      if (!isDuplicate) buckets[targetKey].push(item)
    })

    const recommendationSections = SECTION_DEFINITIONS
      .map(({ key, title, order }) => ({ key, title, order, items: buckets[key] }))
      .filter(section => section.items.length)

    const knowledgeSource = data.health_knowledge || data.health_education || {}
    let knowledgeSections = []
    if (Array.isArray(knowledgeSource.sections)) {
      knowledgeSections = knowledgeSource.sections.map(section => ({
        title: section.subtitle || section.title || '健康知识',
        items: this.getSourceItems(section).map(item => this.normalizeItem(item)).filter(item => item.text)
      })).filter(section => section.items.length)
    } else {
      const items = this.getSourceItems(knowledgeSource).map(item => this.normalizeItem(item)).filter(item => item.text)
      if (items.length) knowledgeSections = [{ title: '健康知识', items }]
    }

    return { recommendationSections, knowledgeSections }
  },

  toggleCompleteness() {
    lightHaptic()
    this.setData({ completenessOpen: !this.data.completenessOpen })
  },

  toggleSection(event) {
    const key = event.currentTarget.dataset.key
    lightHaptic()
    this.setData({ expanded: { ...this.data.expanded, [key]: !this.data.expanded[key] } })
  },

  openRelated(event) {
    const nutrition = event.currentTarget.dataset.key === 'nutrition'
    wx.switchTab({ url: nutrition ? '/pages/nutrition/nutrition' : '/pages/trends/trends' })
  },

  stopThinking() {
    clearTimeout(this._stageTimer)
    this._stageTimer = null
  },

  showStage(index) {
    this.setData({ thinkingStage: THINKING_STAGES[index], ...(index ? {} : { regenerating: true, loadError: '' }) })
    if (index + 1 < THINKING_STAGES.length) {
      this._stageTimer = setTimeout(() => this.showStage(index + 1), index ? 3600 : 1800)
    }
  },

  onChatInput(event) {
    this._chatDraft = event.detail.value
  },

  sendChat(event) {
    const question = (event?.currentTarget?.dataset?.prompt || event?.detail?.value || this._chatDraft || '').trim()
    if (!question || this.data.chatSending || this.data.authError) return
    this._chatDraft = ''
    const history = this.data.chatMessages.slice()
    if (this.data.chatError) history.pop()
    return this.ask([...history, { role: 'user', content: question }])
  },

  retryChat() {
    if (!this.data.chatSending && this.data.chatError) return this.ask(this.data.chatMessages)
  },

  async ask(history) {
    const loginAt = this._viewLoginAt
    const requestId = this._chatRequest = {}
    const current = () => this._isActive && requestId === this._chatRequest && !this.data.authError &&
      (!loginAt || getApp().globalData.loginAt === loginAt)
    if (!current()) return this.onLoginSuccess()
    // 对话仅保存在当前页面。最多携带五轮历史及本次问题。
    const messages = history.slice(-11).map(({ role, content }) => ({ role, content }))
    this.setData({ chatMessages: history, chatSending: true, chatError: '' }, () => {
      if (current() && this._visible !== false) wx.pageScrollTo?.({ selector: '#chat-end', duration: 180 })
    })
    try {
      const result = await chatWithAI(messages, { source: 'miniprogram_ai_page' })
      if (!current()) return
      const content = typeof result?.message === 'string' ? result.message.trim() : ''
      if (!content) throw new Error('没有收到有效回复，请重试')
      const reply = { role: 'assistant', content, lines: replyLines(content) }
      this.setData({ chatSending: false, chatMessages: [...history, reply].slice(-20) })
    } catch (error) {
      if (current()) this.setData({ chatSending: false, chatError: error?.message || '暂时无法回复，请重试' })
      else if (this._isActive && this._visible && requestId === this._chatRequest && !this.data.authError) this.onLoginSuccess()
    }
  },

  async regenerate() {
    if (this._confirming || this.data.regenerating) return
    const loginAt = this._viewLoginAt
    this._confirming = true
    const confirmation = await new Promise(resolve => {
      wx.showModal({
        title: '重新生成今日建议？',
        content: '会根据最新健康数据重新整理建议，可能需要一点时间。',
        confirmText: '重新生成',
        success: resolve,
        fail: () => resolve({ confirm: false })
      })
    })
    this._confirming = false
    if (!confirmation.confirm || !this._isActive || loginAt !== this._viewLoginAt) return

    this.showStage(0)
    try {
      const day = formatLocalDate()
      const result = await regenerateRecommendation(day)
      invalidateAICache()
      if (!this._isActive || loginAt !== this._viewLoginAt) return
      markAIRefresh()
      // 新服务返回完整建议。旧协议或生成跨日时才补一次只读查询。
      const completed = day === formatLocalDate() && result?.requested_date === day &&
        result.source_date === day && result.is_stale === false && result.summary ? result : null
      const updated = await this.loadData({ silent: true, completed })
      if (this._isActive && this._visible !== false && updated && loginAt === this._viewLoginAt) {
        lightHaptic()
        wx.showToast({ title: '建议已重新生成', icon: 'success' })
      }
    } catch (error) {
      if (error?.code === 'TIMEOUT') {
        invalidateAICache()
      }
      if (this._isActive && loginAt === this._viewLoginAt) {
        const msg = error?.message || '重新生成失败，请稍后重试'
        this.setData({ loadError: msg })
        if (typeof wx.showToast === 'function') {
          wx.showToast({ title: msg, icon: 'none', duration: 2800 })
        }
      }
    } finally {
      if (this._isActive && loginAt === this._viewLoginAt) {
        this.stopThinking()
        this.setData({ regenerating: false, thinkingStage: '' })
      }
    }
  },

  retryLoad() {
    this.loadData({ silent: false })
  },

  formatGeneratedTime(value) {
    if (!value) return ''
    const date = parseSafeDate(value)
    if (!date || Number.isNaN(date.getTime())) return ''
    const today = new Date()
    const sameDay = formatLocalDate(date) === formatLocalDate(today)
    const hour = String(date.getHours()).padStart(2, '0')
    const minute = String(date.getMinutes()).padStart(2, '0')
    return sameDay ? `今天 ${hour}:${minute}` : `${date.getMonth() + 1}月${date.getDate()}日 ${hour}:${minute}`
  },

  formatDateDisplay(value) {
    if (!value || !String(value).includes('-')) return value || ''
    const parts = value.split('-')
    return `${parts[1]}月${parts[2]}日`
  }
})
