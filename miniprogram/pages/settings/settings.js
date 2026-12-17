const { getResearchCatalog, openResearch } = require('../../utils/research.js')
const { deviceTime } = require('../../utils/research-view.js')
const { updateView, loadWithSnapshot } = require('../../utils/view-state.js')
// pages/settings/settings.js
const { getUserInfo, updateUserInfo, getPolarAuthStatus, syncPolarData, clearAllCache, clearCache } = require('../../utils/request.js')
const config = require('../../utils/config.js')
const mealImages = require('../../utils/meal-images.js')
const { clearPersistentBusinessCache } = require('../../utils/auth.js')
const { writeSnapshot, snapshotVersion } = require('../../utils/swr-cache.js')
const PROFILE_KEY = 'settings:profile'
const { showPageAuthFailure, retryPageAuthentication, resumePage, needsRefresh, loadView } = require('../../utils/page-auth.js')

// 只整理阅读视图。编辑时从逻辑层保留的原文取值，避免将排版或列表标记写回服务端。
function goalRows(value) {
  const lines = []
  let line = ''
  let depth = 0
  for (const char of String(value || '')) {
    if ('(（[【'.includes(char)) depth++
    if (')）]】'.includes(char) && depth) depth--
    line += char
    if (char === '\n' || (!depth && '；;。'.includes(char))) {
      if (line.trim()) lines.push(line.trim())
      line = ''
    }
  }
  if (line.trim()) lines.push(line.trim())

  return lines.map((source, id) => {
    const heading = /^#{1,6}\s+/.test(source)
    const text = source.replace(/^(?:#{1,6}|[-*•])\s+/, '')
    const numbered = /^\d{1,2}(?:[、)）]|\.(?!\d))/.test(text)
    // 仅强调行首短标签，时间、比例等数字中的冒号保持原样。
    const parts = text.split(/(^[^：:，,。*]{1,15}[^\d：:，,。*][：:]|\*\*[^*]+\*\*)/).filter(Boolean).map((part, index) => {
      const marked = /^\*\*[^*]+\*\*$/.test(part)
      const strong = marked || (index === 0 && /[：:]$/.test(part))
      return { id: index, strong, text: marked ? part.slice(2, -2) : part }
    })
    return { id, heading, bullet: lines.length > 1 && !heading && !numbered, parts }
  })
}

function goalSections(profile) {
  return [
    { title: '我的健康目标', rows: goalRows(profile.health_goal) },
    { title: '训练方案', rows: goalRows(profile.training_plan) }
  ]
}

Page({
  openDataSources() { openResearch('data-sources') },
  openDataQuality() { openResearch('data-quality') },
  openHealthJournal() { openResearch('health-journal') },
  data: {
    loading: true,
    authError: '',
    loadError: '',
    hasContent: false,
    polarAuth: null,
    polarRecord: null,
    polarDeferred: false,
    polarLoading: true,
    polarUnavailable: false,
    hrMax: null,
    restingHr: null,
    weight: null,
    vo2max: null,
    genderOptions: ['男', '女', '其他'],
    genderIndex: -1,
    profileGender: '',
    profileBirthDate: '',
    maxBirthDate: '',
    profileAgeText: '',
    profileWeight: '',
    editingProfile: false,
    savingProfile: false,
    goalSections: [],
    goalDraft: '',
    planDraft: '',
    editingGoal: false,
    savingGoal: false,
    zoneRanges: {
      zone1: { min: 93, max: 111 },
      zone2: { min: 111, max: 130 },
      zone3: { min: 130, max: 148 },
      zone4: { min: 148, max: 167 },
      zone5: { min: 167, max: 185 }
    },
    channelLabel: config.CHANNEL_LABEL,
    appVersion: config.APP_VERSION,
    localMealPreviews: false
  },

  onLoad() {
    console.log('设置页面加载')
    this._isActive = true
    this._hasShownOnce = false
    const now = new Date()
    const maxBirthDate = String(now.getFullYear()) + '-' + String(now.getMonth() + 1).padStart(2, '0')
    this.data.maxBirthDate = maxBirthDate
    return loadWithSnapshot(this, PROFILE_KEY, profile => {
      this.setData({ maxBirthDate, ...(profile ? this.profileView(profile) : {}) })
    }, () => this.loadData({ silent: true }))
  },

  onHide() {
    this._visible = false
    this.stopPolarObserver()
  },

  onShow() {
    this._visible = true
    updateView(this, { localMealPreviews: mealImages.localEnabled() })
    if (!this._hasShownOnce) {
      this._hasShownOnce = true
      if (this._profile && this.data.polarLoading && typeof wx.createIntersectionObserver === 'function') {
        this._polarStartedFromSnapshot = true
        this.loadPolarRecord()
      }
      return
    }

    if (this.onLoginSuccess()) return
    const lastRefresh = this._lastRefresh
    const now = Date.now()
    const app = getApp()
    if (app.globalData.isLoggedIn && (!lastRefresh || needsRefresh(this) || this.data.loadError || now - lastRefresh > 5 * 60 * 1000)) {
      this.loadData({ silent: true })
    } else if (this._pendingPolarRecord) {
      this.loadPolarRecord()
    } else {
      this.observePolarCard()
    }
  },

  onUnload() {
    this._isActive = false
    this.onHide()
  },

  /**
   * 登录成功回调（由 app.js 调用）
   */
  onLoginSuccess() {
    if (!resumePage(this)) return false
    this.loadData({ silent: true })
    return true
  },

  resetSessionState() {
    this._pendingPolarRecord = false
    this._polarStartedFromSnapshot = false
    this.stopPolarObserver()
    this._profile = null
    this._weightDraft = undefined
    this._goalDraft = this._planDraft = ''
    this._profileRevision = (this._profileRevision || 0) + 1
    this._polarRevision = (this._polarRevision || 0) + 1
  },

  onAuthFailure(error) {
    showPageAuthFailure(this, error)
  },

  retryAuthentication() {
    return retryPageAuthentication(this, () => this.loadData({ silent: true }))
  },

  /**
   * 下拉刷新
   */
  retryLoad() { return this.loadData() },

  onPullDownRefresh() {
    if (this.data.authError) return this.retryAuthentication().finally(() => wx.stopPullDownRefresh())
    return this.loadData({ silent: false }).finally(() => {
      wx.stopPullDownRefresh()
    })
  },

  /**
   * 加载数据
   */
  loadData(options = {}) {
    return loadView(this, PROFILE_KEY, options)
  },

  // 首屏复用设备目录。只有接近设备卡片、主动检查或下拉刷新才联系 Polar。
  async loadPolarRecord() {
    this._pendingPolarRecord = false
    const revision = this._polarRevision = (this._polarRevision || 0) + 1
    // 记录和实时检查独立启动。卡片已可见时，实时结果优先，目录慢或失败不阻塞。
    updateView(this, {
      polarDeferred: true, polarLoading: false, polarUnavailable: false, polarAuth: null
    }, () => this.observePolarCard())
    try {
      const result = await getResearchCatalog('sources')
      if (!this._isActive || revision !== this._polarRevision) return
      const polar = result?.connections?.polar
      const active = polar?.active ?? polar?.connected
      const last = polar?.last_sync_at || polar?.last_sync_time
      const record = typeof active === 'boolean' ? { active, lastSync: deviceTime(last) } : null
      updateView(this, { polarRecord: record })
    } catch (error) {
      if (this._isActive && revision === this._polarRevision) {
        updateView(this, { polarRecord: null })
      }
    }
  },

  stopPolarObserver() {
    this._polarObserver?.disconnect()
    this._polarObserver = null
  },

  observePolarCard() {
    if (!this._isActive || !this._visible || this._polarObserver || !this.data.hasContent || !this.data.polarDeferred) return
    try {
      const observer = this._polarObserver = wx.createIntersectionObserver(this)
      observer.relativeToViewport({ bottom: 320 }).observe('#polar-card', result => {
        if (this._polarObserver === observer && this._visible && result.intersectionRatio > 0) {
          this.loadPolarStatus(false)
        }
      })
    } catch (error) {
      this.loadPolarStatus(false)
    }
  },

  checkPolar() {
    if (!this.data.polarLoading) return this.loadPolarStatus(true)
  },

  async loadPolarStatus(force) {
    this._pendingPolarRecord = false
    this.stopPolarObserver()
    updateView(this, { polarDeferred: false, polarLoading: true, polarUnavailable: false, ...(force ? { polarRecord: null } : {}) })
    const revision = this._polarRevision = (this._polarRevision || 0) + 1
    try {
      const polarAuth = await getPolarAuthStatus(force)
      if (this._isActive && revision === this._polarRevision) {
        updateView(this, {
          polarAuth: polarAuth?.connected === true ? { last_sync_time: deviceTime(polarAuth.last_sync_time) } : null,
          polarLoading: false,
          polarUnavailable: typeof polarAuth?.connected !== 'boolean' || /^检查失败/.test(polarAuth.message || '')
        })
      }
    } catch (error) {
      if (this._isActive && revision === this._polarRevision) {
        updateView(this, { polarLoading: false, polarUnavailable: true })
      }
    }
  },

  async performLoadData(options = {}) {
    const { silent = false, force = !silent, current } = options
    const revision = this._profileRevision || 0
    const shouldShowLoading = !this._hasLoadedOnce && !this.data.loading

    if (shouldShowLoading) {
      this.setData({ loading: true })
    }

    try {
      // 首次进入先让资料独占连接，设备目录等资料上屏后再读。手动刷新仍并行检查。
      const deferRecord = !force && typeof wx.createIntersectionObserver === 'function'
      const deviceRevision = this._polarRevision
      const deviceStarted = this._polarStartedFromSnapshot
      this._polarStartedFromSnapshot = false
      const profile = getUserInfo(force)
      if (!deferRecord) this.loadPolarStatus(force)
      const userInfo = await profile
      if (!current() || revision !== (this._profileRevision || 0)) return false
      if (!userInfo || typeof userInfo !== 'object') throw new Error('资料暂不可用')

      const view = this.profileView(userInfo)
      this.cacheProfile(userInfo)
      updateView(this, view, () => {
        if (!deferRecord || deviceStarted || !current() || this._polarRevision !== deviceRevision) return
        if (this._visible) this.loadPolarRecord()
        else this._pendingPolarRecord = true
      })
      this._hasLoadedOnce = true
      this._lastRefresh = Date.now()
      return true
    } catch (error) {
      if (!current() || revision !== (this._profileRevision || 0)) return false
      updateView(this, { loading: false, loadError: this._hasLoadedOnce ? '更新失败，已保留上次设置' : '设置暂时无法加载' })

      if (!silent || !this._hasLoadedOnce) {
        wx.showToast({
          title: '加载失败',
          icon: 'none'
        })
      }
      return false
    }
  },

  profileView(userInfo) {
    const hrMax = userInfo?.hr_max || 185
    const zoneRanges = this.calculateZoneRanges(hrMax)
    const gender = userInfo?.gender || ''
    const birthDate = userInfo?.birth_year && userInfo?.birth_month
      ? `${userInfo.birth_year}-${String(userInfo.birth_month).padStart(2, '0')}`
      : ''
    this.rememberProfile(userInfo)
    return {
      hrMax,
      restingHr: userInfo?.resting_hr || null,
      weight: userInfo?.weight || null,
      vo2max: userInfo?.vo2max || null,
      ...(this.data.editingProfile ? {} : {
        genderIndex: this.data.genderOptions.indexOf(gender),
        profileGender: gender,
        profileBirthDate: birthDate,
        profileAgeText: this.calculateAgeText(userInfo?.birth_year, userInfo?.birth_month),
        profileWeight: userInfo?.weight != null ? String(userInfo.weight) : '',
      }),
      goalSections: goalSections(userInfo),
      zoneRanges,
      hasContent: true,
      loadError: '',
      loading: false
    }
  },

  cacheProfile(profile) {
    if (!this._viewLoginAt) return
    const snapshot = {}
    for (const key of ['hr_max', 'resting_hr', 'weight', 'vo2max', 'gender', 'birth_year',
      'birth_month', 'health_goal', 'training_plan']) {
      if (profile[key] != null) snapshot[key] = profile[key]
    }
    writeSnapshot(PROFILE_KEY, snapshot, this._viewLoginAt)
  },

  // 原文、内部标识和营养目标无需随页面渲染重复传输。
  rememberProfile(profile) {
    this._profile = profile
    if (profile.nutrition_targets) getApp().globalData.nutritionTargets = profile.nutrition_targets
  },

  async persistProfile(changes) {
    const loginAt = this._viewLoginAt
    const result = await updateUserInfo(changes, loginAt)
    if (loginAt && (loginAt !== this._viewLoginAt || loginAt !== getApp().globalData.loginAt)) {
      throw new Error('登录已更新，请刷新资料')
    }
    this._profileRevision = (this._profileRevision || 0) + 1
    clearCache('/api/v1/user/profile')
    const saved = { ...this._profile, ...changes }
    // 仅合并本次修改的字段，避免并行保存资料和目标时相互覆盖。
    for (const key of Object.keys(changes)) {
      if (result?.[key] !== undefined) saved[key] = result[key]
    }
    if (result?.nutrition_targets) saved.nutrition_targets = result.nutrition_targets
    this._loadVersion = snapshotVersion(PROFILE_KEY)
    this.cacheProfile(saved)
    this.rememberProfile(saved)
    return saved
  },

  /**
   * 计算心率区间
   */
  calculateZoneRanges(hrMax) {
    return {
      zone1: {
        min: Math.round(hrMax * 0.5),
        max: Math.round(hrMax * 0.6)
      },
      zone2: {
        min: Math.round(hrMax * 0.6),
        max: Math.round(hrMax * 0.7)
      },
      zone3: {
        min: Math.round(hrMax * 0.7),
        max: Math.round(hrMax * 0.8)
      },
      zone4: {
        min: Math.round(hrMax * 0.8),
        max: Math.round(hrMax * 0.9)
      },
      zone5: {
        min: Math.round(hrMax * 0.9),
        max: hrMax
      }
    }
  },

  calculateAgeText(year, month) {
    if (!year || !month) return ''
    const now = new Date()
    let age = now.getFullYear() - Number(year)
    if (now.getMonth() + 1 < Number(month)) age -= 1
    return age >= 0 ? `${age} 岁` : ''
  },

  startProfileEdit() {
    this._weightDraft = this.data.profileWeight
    this.setData({ editingProfile: true })
  },

  cancelProfileEdit() {
    this._weightDraft = undefined
    const userInfo = this._profile || {}
    const gender = userInfo.gender || ''
    this.setData({
      editingProfile: false,
      genderIndex: this.data.genderOptions.indexOf(gender),
      profileGender: gender,
      profileAgeText: this.calculateAgeText(userInfo.birth_year, userInfo.birth_month),
      profileBirthDate: userInfo.birth_year && userInfo.birth_month
        ? `${userInfo.birth_year}-${String(userInfo.birth_month).padStart(2, '0')}`
        : '',
      profileWeight: userInfo.weight != null ? String(userInfo.weight) : ''
    })
  },

  onGenderChange(event) {
    const genderIndex = Number(event.detail.value)
    this.setData({
      genderIndex,
      profileGender: this.data.genderOptions[genderIndex] || ''
    })
  },

  onBirthDateChange(event) {
    this.setData({ profileBirthDate: event.detail.value })
  },

  onWeightInput(event) {
    this._weightDraft = event.detail.value
  },

  async saveProfile() {
    if (this.data.savingProfile) return
    const weight = Number(this._weightDraft ?? this.data.profileWeight)
    if (!this.data.profileGender || !this.data.profileBirthDate || !weight) {
      wx.showToast({ title: '请完整填写个人资料', icon: 'none' })
      return
    }
    if (weight < 20 || weight > 300) {
      wx.showToast({ title: '请输入 20–300 kg 的体重', icon: 'none' })
      return
    }

    const [birthYear, birthMonth] = this.data.profileBirthDate.split('-').map(Number)
    this.setData({ savingProfile: true })
    try {
      const saved = await this.persistProfile({
        gender: this.data.profileGender,
        birth_year: birthYear,
        birth_month: birthMonth,
        weight
      })
      if (!this._isActive) return
      this.setData({
        weight: saved.weight,
        profileWeight: String(saved.weight),
        profileAgeText: this.calculateAgeText(saved.birth_year, saved.birth_month),
        editingProfile: false,
        savingProfile: false
      })
      wx.showToast({ title: '资料已保存', icon: 'success' })
    } catch (error) {
      console.error('保存个人资料失败:', error)
      this.setData({ savingProfile: false })
      wx.showToast({ title: error.message || '保存失败，请重试', icon: 'none' })
    }
  },

  startGoalEdit() {
    this._goalDraft = this._profile?.health_goal || ''
    this._planDraft = this._profile?.training_plan || ''
    this.setData({ editingGoal: true, goalDraft: this._goalDraft, planDraft: this._planDraft })
  },

  cancelGoalEdit() {
    this._goalDraft = this._planDraft = ''
    this.setData({ editingGoal: false, goalDraft: '', planDraft: '' })
  },

  onGoalInput(event) {
    // 原生输入框已经显示最新文字，避免每按一次键再把整段文字发回去。
    this._goalDraft = event.detail.value
  },

  onPlanInput(event) {
    this._planDraft = event.detail.value
  },

  async saveGoalSettings() {
    if (this.data.savingGoal) return

    const goalDraft = this._goalDraft ?? this.data.goalDraft
    const planDraft = this._planDraft ?? this.data.planDraft
    if (!goalDraft.trim() || !planDraft.trim()) {
      wx.showToast({ title: '请填写健康目标和训练方案', icon: 'none' })
      return
    }

    this.setData({ savingGoal: true })
    try {
      const changes = { health_goal: goalDraft, training_plan: planDraft }
      const saved = await this.persistProfile(changes)
      if (!this._isActive) return
      this._goalDraft = this._planDraft = ''
      this.setData({
        goalSections: goalSections(saved),
        goalDraft: '',
        planDraft: '',
        editingGoal: false,
        savingGoal: false
      })
      wx.showToast({ title: '目标已同步', icon: 'success' })
    } catch (error) {
      console.error('保存健康目标失败:', error)
      this.setData({ savingGoal: false })
      wx.showToast({ title: error.message || '保存失败，请重试', icon: 'none' })
    }
  },

  /**
   * 授权Polar
   */
  authorizePolar() {
    wx.showModal({
      title: 'Polar 授权',
      content: '当前版本暂不支持在小程序内直接发起 Polar 授权。请先在 Web 端完成授权，后续小程序会自动显示同步状态。',
      showCancel: false,
      confirmText: '我知道了'
    })

    // TODO: 实现Polar OAuth授权流程
    // 由于微信小程序限制，可能需要：
    // 1. 生成授权链接
    // 2. 复制链接到剪贴板
    // 3. 提示用户在浏览器中打开
  },

  /**
   * 同步Polar数据
   */
  async syncPolarData() {
    if (this._syncing) return
    this._syncing = true
    try {
      await this.confirmPolarSync()
    } finally {
      this._syncing = false
    }
  },

  async confirmPolarSync() {
    const result = await wx.showModal({
      title: '同步数据',
      content: '确定要立即同步Polar训练数据吗？这可能需要几秒钟。',
      confirmText: '同步',
      cancelText: '取消'
    })

    if (!result.confirm) {
      return
    }

    wx.showLoading({
      title: '同步中...',
      mask: true
    })

    try {
      const syncResult = await syncPolarData(7)

      console.log('Polar数据同步成功')
      clearCache('/api/v1/polar/status')
      clearCache('/api/v1/training')

      // 同步不改变个人资料，仅刷新设备状态。
      this.loadPolarStatus(true)
      wx.hideLoading()

      wx.showToast({
        title: `同步成功，新增${syncResult.new_count || 0}条记录`,
        icon: 'success',
        duration: 2000
      })
    } catch (error) {
      console.error('同步失败:', error)
      wx.hideLoading()

      wx.showToast({
        title: error.message || '同步失败，请重试',
        icon: 'none'
      })
    }
  },

  /**
   * 修改最大心率
   */
  async updateHrMax() {
    // 弹出输入框
    const result = await wx.showModal({
      title: '修改最大心率',
      content: `当前值: ${this.data.hrMax || 185} bpm`,
      editable: true,
      placeholderText: '请输入最大心率（如: 185）'
    })

    if (!result.confirm || !result.content) {
      return
    }

    const newHrMax = parseInt(result.content)

    if (isNaN(newHrMax) || newHrMax < 100 || newHrMax > 220) {
      wx.showToast({
        title: '请输入有效的心率值（100-220）',
        icon: 'none'
      })
      return
    }

    wx.showLoading({ title: '保存中...' })

    try {
      await this.persistProfile({ hr_max: newHrMax })

      // 重新计算Zone区间
      const zoneRanges = this.calculateZoneRanges(newHrMax)

      this.setData({
        hrMax: newHrMax,
        zoneRanges
      })

      wx.hideLoading()

      wx.showToast({
        title: '保存成功',
        icon: 'success'
      })
    } catch (error) {
      console.error('保存失败:', error)
      wx.hideLoading()

      wx.showToast({
        title: '保存失败，请重试',
        icon: 'none'
      })
    }
  },

  toggleMealPreviews(event) {
    try {
      mealImages.setLocalEnabled(event.detail.value)
    } catch {
      wx.showToast({ title: '保存失败，请重试', icon: 'none' })
    }
    this.setData({ localMealPreviews: mealImages.localEnabled() })
  },

  /**
   * 清除本地缓存
   */
  async clearCache() {
    const result = await wx.showModal({
      title: '清除缓存',
      content: '确定要清除本地缓存吗？这不会影响服务器数据。',
      confirmText: '清除',
      confirmColor: '#C62828',
      cancelText: '取消'
    })

    if (!result.confirm) {
      return
    }

    try {
      clearAllCache()
      clearPersistentBusinessCache()

      wx.showToast({
        title: '缓存已清除',
        icon: 'success'
      })
    } catch (error) {
      console.error('清除缓存失败:', error)
      wx.showToast({
        title: '清除失败',
        icon: 'none'
      })
    }
  },

  /**
   * 刷新所有数据
   */
  async refreshAllData() {
    wx.showLoading({
      title: '刷新中...',
      mask: true
    })

    try {
      clearAllCache()
      if (!await this.loadData({ silent: true, force: true })) throw new Error('加载失败')

      wx.hideLoading()

      wx.showToast({
        title: '刷新成功',
        icon: 'success'
      })
    } catch (error) {
      wx.hideLoading()

      wx.showToast({
        title: '刷新失败',
        icon: 'none'
      })
    }
  }
})
