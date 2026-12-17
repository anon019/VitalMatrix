// app.js
const { getDashboardTodayBundle, clearAllCache } = require('./utils/request.js')
const {
  migrateAuthStorage,
  invalidateSessionCache,
  ensureAuthenticated: ensureSilentAuthentication,
  clearAuthSession,
  clearPersistentBusinessCache
} = require('./utils/auth.js')

App({
  globalData: {
    userInfo: null,
    token: null,
    isLoggedIn: false,
    isLoggingIn: false,
    authError: ''
  },

  onLaunch(options = {}) {
    require('./utils/api-route.js').start()
    this._launchPath = options.path || 'pages/index/index'
    console.log('Health Assistant 启动')
    const migrated = migrateAuthStorage()
    if (migrated) clearAllCache()
    // 分析字段升级后仅清理业务缓存，保留认证和待上传图片草稿。
    if (wx.getStorageSync('mealAnalysisSchemaVersion') !== 1) {
      clearPersistentBusinessCache()
      clearAllCache()
      wx.setStorageSync('mealAnalysisSchemaVersion', 1)
    }

    // 页面统一等待这个 Promise，认证完成前不发业务请求。
    this.authReadyPromise = this.initializeAuthentication()
    // 登录和线路检查先开始，图片清理不挡住首次网络请求。
    require('./utils/meal-images.js').pruneLocal()
    // 标记启动 Promise 的拒绝已被观察；页面仍可通过原 Promise得到错误。
    this.authReadyPromise.catch(() => {})
  },

  onHide() {
    // 回前台时重新核对存储，后台不启动新的预取。
    invalidateSessionCache()
    clearTimeout(this._mealPrimeTimer)
    this._mealPrimeTimer = null
  },

  initializeAuthentication() {
    return this.ensureAuthenticated()
      .then(session => {
        this.notifyLoginSuccess()
        return session
      })
      .catch(error => {
        this.notifyAuthFailure(error)
        throw error
      })
  },

  /**
   * 应用内唯一认证入口。底层 Promise 由 utils/auth.js 全局去重。
   */
  ensureAuthenticated(options = {}) {
    this.globalData.isLoggingIn = true
    this.globalData.authError = ''

    return ensureSilentAuthentication(options)
      .then(session => {
        this.applyAuthSession(session)
        return session
      })
      .catch(error => {
        this.applyAuthSession(null)
        this.globalData.authError = error.message || '数据连接失败，请稍后重试'
        throw error
      })
      .finally(() => {
        this.globalData.isLoggingIn = false
      })
  },

  whenAuthenticated() {
    if (this.globalData.isLoggedIn) return this.ensureAuthenticated()
    return this.authReadyPromise || this.ensureAuthenticated()
  },

  retryAuthentication() {
    // 重试时可能已有其他页面完成认证。复用有效会话，不重置缓存或草稿。
    if (this._retryPromise) return this._retryPromise
    this._retryPromise = this.initializeAuthentication().finally(() => { this._retryPromise = null })
    this.authReadyPromise = this._retryPromise
    this.authReadyPromise.catch(() => {})
    return this.authReadyPromise
  },

  applyAuthSession(session) {
    if (this.globalData.loginAt && this.globalData.loginAt !== session?.loginAt) {
      delete this.globalData.nutritionTargets
      delete this.globalData.openingMeal
      delete this.globalData.unavailableMealImages
    }
    this.globalData.loginAt = session?.loginAt || 0
    if (!session) {
      if (this.globalData.isLoggedIn) this.authReadyPromise = null
      this.globalData.token = null
      this.globalData.userInfo = null
      this.globalData.isLoggedIn = false
      return
    }

    this.globalData.token = session.accessToken
    this.globalData.userInfo = session.userId
      ? { userId: session.userId, isNewUser: session.isNewUser === true }
      : null
    this.globalData.isLoggedIn = true
    this.globalData.authError = ''
  },

  clearLoginState() {
    clearAuthSession()
    clearAllCache()
    clearPersistentBusinessCache()
    this.applyAuthSession(null)
    console.log('[Auth] 数据连接状态已清除')
  },

  // 启动预取与页面加载共用同一计时器，切页或换登录时放弃后台预取。
  scheduleRecentMeals(loginAt) {
    if (this._mealPrimeTimer && this._mealPrimeLogin === loginAt) return
    clearTimeout(this._mealPrimeTimer)
    this._mealPrimeLogin = loginAt
    this._mealPrimeTimer = setTimeout(() => {
      this._mealPrimeTimer = null
      if (typeof getCurrentPages !== 'function') return
      const pages = getCurrentPages()
      const page = pages[pages.length - 1]
      if (!this.globalData.isLoggedIn || this.globalData.loginAt !== loginAt ||
          (page && (page.route !== 'pages/index/index' || page._visible === false))) return
      require('./utils/meal-feed.js').primeRecentMeals(loginAt)
    }, 120)
  },

  notifyLoginSuccess() {
    // 后台页面在 onShow 时自行恢复，避免多个标签页同时拉取。
    const pages = getCurrentPages()
    const current = pages[pages.length - 1]
    if (current && typeof current.onLoginSuccess === 'function' && !current.data?.authRetrying) {
      current.onLoginSuccess()
    }
    if (!pages.length) {
      const home = this._launchPath === 'pages/index/index'
      if (home) {
        getDashboardTodayBundle().catch(() => null)
        if (this.globalData.loginAt) this.scheduleRecentMeals(this.globalData.loginAt)
      } else if (this._launchPath === 'pages/nutrition/nutrition' && this.globalData.loginAt) {
        require('./utils/meal-feed.js').primeRecentMeals(this.globalData.loginAt)
      }
    }
  },

  notifyAuthFailure(error) {
    getCurrentPages().forEach(page => {
      if (page.onAuthFailure && typeof page.onAuthFailure === 'function') {
        page.onAuthFailure(error)
      }
    })
  }
})
