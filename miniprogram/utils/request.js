/**
 * HTTP请求封装
 * 包含智能缓存层：请求去重 + 内存缓存 + 按接口配置过期时间
 */
const config = require('./config.js')
const routes = require('./api-route.js')
const mealImages = require('./meal-images.js')
const { formatLocalDate, formatLocalDateTime } = require('./date.js')
const {
  ensureAuthenticated,
  getAccessToken,
  invalidateSessionCache,
  clearAuthSession,
  clearPersistentBusinessCache
} = require('./auth.js')

/**
 * 将后端返回的相对 API 地址补全为绝对地址。
 * 不解析、不重组 query，避免破坏签名参数的原始顺序和编码。
 */
function resolveApiUrl(value) {
  if (!value) return ''
  const url = String(value)
  if (/^https?:\/\//i.test(url)) return url
  const base = url.startsWith('/api/v1/nutrition/media?') ? routes.mediaBase() : config.API_BASE_URL
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`
}

// ========== 缓存配置 ==========
const CACHE_CONFIG = {
  '/api/v1/dashboard/today-bundle': 10 * 60 * 1000, // 10分钟（首页聚合BFF）
  '/api/v1/dashboard/today': 10 * 60 * 1000,        // 10分钟
  '/api/v1/trends/bundle': 10 * 60 * 1000,          // 10分钟（趋势聚合BFF）
  '/api/v1/oura/sleep/grouped': 10 * 60 * 1000,     // 10分钟
  '/api/v1/oura/sleep': 10 * 60 * 1000,             // 10分钟
  '/api/v1/oura/readiness': 10 * 60 * 1000,         // 10分钟
  '/api/v1/oura/activity': 10 * 60 * 1000,          // 10分钟
  '/api/v1/oura/stress': 10 * 60 * 1000,            // 10分钟
  '/api/v1/oura/spo2': 10 * 60 * 1000,              // 10分钟
  '/api/v1/oura/heartrate-detail/batch': 10 * 60 * 1000, // 10分钟
  '/api/v1/oura/heartrate-detail': 10 * 60 * 1000,  // 10分钟
  '/api/v1/training/today': 30 * 60 * 1000,         // 30分钟
  '/api/v1/training/weekly': 10 * 60 * 1000,        // 10分钟
  '/api/v1/training/history': 10 * 60 * 1000,       // 10分钟
  '/api/v1/ai/recommendation': 10 * 60 * 1000,      // 10分钟
  '/api/v1/user/profile': 5 * 60 * 1000,
  '/api/v1/polar/status': 60 * 1000,
  '/api/v1/nutrition/meals': 30 * 60 * 1000,        // 30分钟
  '/api/v1/nutrition/daily': 10 * 60 * 1000,        // 与饮食页刷新周期一致
  '/api/v1/nutrition/weekly': 10 * 60 * 1000,       // 10分钟
  '/api/v1/trends/overview': 10 * 60 * 1000,        // 10分钟
  'default': 10 * 60 * 1000                         // 默认10分钟
}

const BUNDLE_FIELDS = {
  '/api/v1/dashboard/today-bundle': ['dashboard', 'training_today', 'training_history', 'training_weekly', 'recommendation', 'readiness', 'sleep_grouped', 'activity', 'spo2', 'stress'],
  '/api/v1/trends/bundle': ['overview', 'training', 'readiness', 'activity', 'sleep_grouped', 'stress', 'spo2', 'heartrate_details']
}

// 内存缓存存储
const requestCache = Object.create(null)
const MAX_ENTRIES = 48
const toastTimestamps = {}
let authenticationRefreshPromise = null

/**
 * 生成缓存Key
 */
function generateCacheKey(method, url, data) {
  const keys = Object.keys(data).sort()
  const params = keys.length > 0 ? `?${keys.map(k => `${encodeURIComponent(k)}=${encodeURIComponent(data[k])}`).join('&')}` : ''
  return `${method}:${url}${params}`
}

/**
 * 获取接口的缓存过期时间
 */
function getCacheTTL(url) {
  // 精确匹配
  if (CACHE_CONFIG[url]) {
    return CACHE_CONFIG[url]
  }
  // 前缀匹配（处理带参数的URL如 /api/v1/nutrition/daily/2025-01-01）
  for (const key in CACHE_CONFIG) {
    if (url.startsWith(key)) {
      return CACHE_CONFIG[key]
    }
  }
  return CACHE_CONFIG['default']
}

/**
 * 检查缓存是否有效
 */
function isFresh(entry, ttl) {
  if (!entry?.timestamp) return false
  const age = Date.now() - entry.timestamp
  return age >= 0 && age < ttl
}

// 分页和任意日期范围不能让一个长会话无限保留数据。进行中的读取仍只发一次。
function pruneCache() {
  const keys = Object.keys(requestCache)
  if (keys.length <= MAX_ENTRIES) return
  const done = keys.filter(k => !requestCache[k].pending)
    .sort((a, b) => (requestCache[a].timestamp || 0) - (requestCache[b].timestamp || 0))
  for (const key of done.slice(0, keys.length - MAX_ENTRIES)) delete requestCache[key]
}

const swrCache = require('./swr-cache.js') || {}

function clearSwrSnapshotsSafely() {
  if (swrCache && typeof swrCache.clearAllSnapshots === 'function') {
    swrCache.clearAllSnapshots()
  }
}

/**
 * 清除所有缓存
 */
function clearAllCache() {
  invalidateSessionCache?.()
  mealImages.clear()
  Object.keys(requestCache).forEach(key => delete requestCache[key])
  clearSwrSnapshotsSafely()
  console.log('[Cache] 已清除所有缓存')
}

/**
 * 清除指定URL的缓存
 */
function clearCache(url, { keepRecent = false } = {}) {
  if (!url) {
    clearAllCache()
    return
  }
  // 变更源数据时，同时失效引用它的聚合结果。单条餐食详情刷新不影响其他页面。
  const shared = ['/api/v1/nutrition', '/api/v1/oura', '/api/v1/training', '/api/v1/user/profile'].includes(url)
  if (url === '/api/v1/nutrition' || url === '/api/v1/nutrition/meals') {
    mealImages.clear({ keepRecent })
    if (!keepRecent) swrCache.removeSnapshot('nutrition:recent')
  }
  const ai = url.startsWith('/api/v1/ai/')
  const dashboard = shared || ai || url.startsWith('/api/v1/dashboard')
  const trends = shared || url.startsWith('/api/v1/trends')
  const prefixes = [url]
  if (shared) prefixes.push('/api/v1/research/days', '/api/v1/research/catalog')
  if (dashboard) prefixes.push('/api/v1/dashboard')
  if (trends) prefixes.push('/api/v1/trends')
  Object.keys(requestCache).forEach(key => {
    if (prefixes.some(prefix => key.startsWith('GET:' + prefix))) delete requestCache[key]
  })
  if (dashboard) invalidateView('lastRefreshTime', ['index:today'])
  if (trends) invalidateView('trendsLastRefresh', ['trends:7', 'trends:14', 'trends:30'])
  if (url === '/api/v1/user/profile') invalidateView('settingsLastRefresh', ['settings:profile'])
  if (ai) invalidateView('aiLastRefresh', ['ai:today'])
}

function invalidateAICache() {
  clearCache('/api/v1/ai/recommendation')
}

function invalidateView(refreshKey, keys) {
  keys.forEach(swrCache.removeSnapshot)
  if (typeof wx.removeStorageSync === 'function') wx.removeStorageSync(refreshKey)
}

// 只有旧服务明确缺少聚合路由时才拆分请求，限流、超时、认证失败均直接交给页面处理。
function legacyFallback(error) {
  if (error.code === 404 || error.code === 405) return null
  throw error
}

function showThrottledToast(key, title, duration = 2000) {
  const now = Date.now()
  const throttleWindow = duration + 300

  if (toastTimestamps[key] && now - toastTimestamps[key] < throttleWindow) {
    return
  }

  toastTimestamps[key] = now
  wx.showToast({
    title,
    icon: 'none',
    duration
  })
}

// 业务读取也可能触发过期续签，及时更新保留标签页用来隔离数据的登录时间。
function requestSession() {
  return ensureAuthenticated().then(session => {
    const app = typeof getApp === 'function' && getApp()
    if (session?.loginAt && app?.globalData?.loginAt !== session.loginAt && app?.applyAuthSession) {
      app.applyAuthSession(session)
    }
    return session
  })
}

function syncAppAuthentication(session = null) {
  try {
    const app = getApp()
    if (app && typeof app.applyAuthSession === 'function') {
      app.applyAuthSession(session)
    }
  } catch (error) {
    console.warn('[Auth] 同步全局认证状态失败:', error)
  }
}

function notifyAppAuthenticationFailure(error) {
  try {
    const app = getApp()
    if (!app) return
    app.globalData.authError = error?.message || '登录状态异常，请稍后重试'
    if (typeof app.notifyAuthFailure === 'function') {
      app.notifyAuthFailure(error)
    }
  } catch (syncError) {
    console.warn('[Auth] 同步认证失败状态异常:', syncError)
  }
}

function createRequestError(response, authRetryCount = 0) {
  const statusCode = response.statusCode
  const data = response.data || {}
  const backendMessage = data.detail || data.message || ''
  const retryAfter = response.header?.['Retry-After'] || response.header?.['retry-after'] || ''
  const rateLimitMessage = retryAfter
    ? `操作过于频繁，请 ${retryAfter} 秒后重试`
    : '操作过于频繁，请稍后重试'
  const messages = {
    401: authRetryCount > 0 ? '登录状态异常，请稍后重试' : '登录状态已失效，正在重新连接',
    403: '当前微信账号未获授权',
    422: '请求结构错误，请联系开发者',
    429: rateLimitMessage,
    500: '服务端异常，请稍后重试',
    502: '本次请求未成功，请稍后重试',
    503: '服务暂不可用'
  }

  if (statusCode === 422) {
    console.error('[API Contract Error]', data)
  }

  return {
    code: statusCode,
    statusCode,
    data,
    retryAfter,
    message: messages[statusCode] || backendMessage || '请求失败'
  }
}

function refreshAuthenticationAfter401(failedToken) {
  const currentToken = getAccessToken()
  if (currentToken && failedToken && currentToken !== failedToken) {
    return Promise.resolve(currentToken)
  }
  if (authenticationRefreshPromise) return authenticationRefreshPromise

  clearAuthSession()
  clearAllCache()
  clearPersistentBusinessCache()
  syncAppAuthentication(null)

  const promise = ensureAuthenticated({ force: true })
    .then(session => {
      syncAppAuthentication(session)
      return session.accessToken
    })
    .catch(error => {
      notifyAppAuthenticationFailure(error)
      throw error
    })
    .finally(() => {
      if (authenticationRefreshPromise === promise) authenticationRefreshPromise = null
    })

  authenticationRefreshPromise = promise
  return promise
}

// 只为饮食页的只读数据预留一次重连机会。轮询、上传和生成请求独立处理。
const MEAL_READ = /^\/api\/v1\/nutrition\/(?:meals(?:\/[a-zA-Z0-9-]+(?:\/analysis-status)?)?|daily\/\d{4}-\d{2}-\d{2}|weekly)$/

function sendRequest(options, retried = false) {
  const { url, method, data, timeout, tokenUsed, authRetryCount } = options
  const epoch = routes.current()
  const direct = !retried && !options.forceOriginal && !options.alternateRead && url.startsWith('/api/v1/') &&
    (method === 'GET' ? routes.available() : routes.directReady())
  const statusRead = method === 'GET' && url.endsWith('/analysis-status')
  const canFallback = direct && method === 'GET' && (!options.pairedRead || statusRead) && !authRetryCount
  const canReconnect = !statusRead && !options.pairedRead && !retried && !authRetryCount && method === 'GET' && MEAL_READ.test(url) && timeout >= 8000
  const daily = url.startsWith('/api/v1/nutrition/daily/')
  const deadline = Date.now() + timeout
  // 只缩短这一次直连尝试。微信在发包前拦截时，原域名仍可使用首屏的完整剩余时间。
  let attemptTimeout = timeout
  if (direct && options.pairedRead && url === '/api/v1/nutrition/meals' && data.page === 1 && data.quick_view) {
    attemptTimeout = Math.min(2500, timeout)
  } else if (canFallback) {
    // 长轮询应留出服务端等待时间，原站只用剩余预算，不再重连。
    attemptTimeout = Math.min(3000 + (statusRead ? Number(data.wait_ms) || 0 : 0), timeout)
  } else if (canReconnect) attemptTimeout = daily ? 6000 : 4000
  const header = { 'Content-Type': 'application/json' }
  if (tokenUsed) header.Authorization = `Bearer ${tokenUsed}`

  return new Promise((resolve, reject) => {
    const fallback = () => {
      if (direct) routes.failed(epoch)
      const remaining = deadline - Date.now()
      if (!canFallback || remaining < 1000 || (tokenUsed && tokenUsed !== getAccessToken(true))) return false
      resolve(sendRequest({ ...options, timeout: remaining }, true))
      return true
    }
    wx.request({
      url: direct ? config.DIRECT_API_BASE_URL + url : resolveApiUrl(url),
      method,
      data,
      header,
      // 汇总与列表错开重连，避免同时丢弃两个仍有机会完成的读取。
      ...(direct || (method === 'GET' && (MEAL_READ.test(url) || url === '/api/v1/dashboard/today-bundle'))
        ? { enableHttp2: statusRead || direct || (!daily && !options.alternateRead && !retried) } : {}),
      timeout: attemptTimeout,
      success(response) {
        if (response.statusCode >= 200 && response.statusCode < 300) {
          if (method === 'GET' && tokenUsed && getAccessToken(true) !== tokenUsed) {
            reject({ code: 'SESSION_CHANGED', message: '登录状态已更新，请刷新' })
            return
          }
          if (direct) routes.succeeded(epoch, response.header)
          if (options.onTimingHeaders) options.onTimingHeaders(response.header || {}, response.profile)
          resolve(response.data)
          return
        }
        if (direct && !response.header?.['Retry-After'] && !response.header?.['retry-after'] &&
            [502, 503, 504, 520, 522, 524, 525, 526].includes(response.statusCode)) {
          if (fallback()) return
          if (response.statusCode === 503 && options.pairedRead && method === 'GET') {
            reject({ code: -1, message: '线路暂时不可用' })
            return
          }
        }
        reject(createRequestError(response, authRetryCount))
      },
      fail(error) {
        const isTimeout = /timeout/i.test(error.errMsg || '')
        const remaining = deadline - Date.now()
        // 微信在发包前拒绝未登记的域名。预取也应立即回到原地址，不能等用户切页才补读。
        if (direct && method === 'GET' && routes.domainRejected(error)) {
          routes.failed(epoch, error)
          if (remaining >= 1000 && (!tokenUsed || tokenUsed === getAccessToken(true))) {
            resolve(sendRequest({ ...options, timeout: remaining, forceOriginal: true }))
            return
          }
        }
        if (direct && fallback()) return
        if (!direct && isTimeout && canReconnect && remaining >= 1000 && tokenUsed === getAccessToken(true)) {
          resolve(sendRequest({ ...options, timeout: remaining }, true))
          return
        }
        console.warn(`[API Error] ${method}`, isTimeout ? 'TIMEOUT' : 'NETWORK')
        reject({
          code: isTimeout ? 'TIMEOUT' : -1,
          message: isTimeout ? '请求超时，请稍后重试' : '网络请求失败，请检查网络连接',
          detail: error.errMsg || ''
        })
        if (!options.pairedRead) showThrottledToast('network-error', '网络请求失败')
      }
    })
  })
}

/**
 * 发起HTTP请求
 * @param {Object} options 请求配置
 * @param {String} options.url 请求路径（相对路径）
 * @param {String} options.method 请求方法
 * @param {Object} options.data 请求数据
 * @param {Boolean} options.needAuth 是否需要认证（默认true）
 * @returns {Promise}
 */
async function request(options) {
  const session = options.needAuth === false ? null : await requestSession()
  if (options.expectedLoginAt && session?.loginAt !== options.expectedLoginAt) {
    throw { code: 'SESSION_CHANGED', message: '登录已更新，请刷新后重试' }
  }
  return dispatchRequest(options, session)
}

async function dispatchRequest(options, session) {
  const {
    url,
    method = 'GET',
    data = {},
    needAuth = true,
    timeout = config.REQUEST_TIMEOUT,
    _authRetryCount = 0
  } = options

  // 只在本次鉴权恢复中使用，避免上层捕获、记录错误时一并带出会话令牌。
  const tokenUsed = needAuth ? session.accessToken || getAccessToken() : ''
  try {
    return await sendRequest({
      url,
      method,
      data,
      timeout,
      pairedRead: options.pairedRead,
      alternateRead: options.alternateRead,
      onTimingHeaders: options.onTimingHeaders,
      tokenUsed,
      authRetryCount: _authRetryCount
    })
  } catch (error) {
    if (needAuth && error?.code === 401 && _authRetryCount === 0) {
      await refreshAuthenticationAfter401(tokenUsed)
      return request({ ...options, _authRetryCount: 1 })
    }

    if (error?.code === 401 && _authRetryCount > 0) {
      clearAuthSession()
      clearAllCache()
      clearPersistentBusinessCache()
      syncAppAuthentication(null)
      error.message = '登录状态异常，请稍后重试'
      notifyAppAuthenticationFailure(error)
    }

    if (error?.code === 403) {
      showThrottledToast('auth-forbidden', '当前微信账号未获授权', 2600)
    }
    throw error
  }
}

/**
 * GET请求（带缓存）
 * @param {String} url 请求路径
 * @param {Object} data 请求参数
 * @param {Boolean} needAuth 是否需要认证
 * @param {Boolean} forceRefresh 是否强制刷新（跳过缓存）
 */
function get(url, data = {}, needAuth = true, forceRefresh = false, policy) {
  if (needAuth) {
    return requestSession().then(session => getWithCache(url, data, needAuth, forceRefresh, session, policy))
  }
  return getWithCache(url, data, needAuth, forceRefresh, null, policy)
}

function getWithCache(url, data, needAuth, forceRefresh, session, policy = {}) {
  const cacheKey = generateCacheKey('GET', url, data)

  // 登录和日期都是读取边界，含尚未完成的请求。业务缓存不保存访问令牌。
  const requestDay = formatLocalDate()
  const loginAt = needAuth ? session?.loginAt || 0 : null
  const previous = requestCache[cacheKey]
  const current = previous?.day === requestDay && previous.loginAt === loginAt
  // 分包在跳转期间启动读取。即使导航比接口慢，也只交接一次结果或失败。
  if (current && previous.pending) {
    if (!policy.navigation) previous.navigation = false
    return previous.pending
  }
  if (current && !forceRefresh && !policy.navigation && previous.navigation && isFresh(previous, 5000)) {
    previous.navigation = false
    if (previous.error || policy.ttl === 0) delete requestCache[cacheKey]
    return previous.error ? Promise.reject(previous.error) : Promise.resolve(previous.data)
  }
  if (current && !forceRefresh && !previous.error && isFresh(previous, policy.ttl ?? getCacheTTL(url))) {
    return Promise.resolve(previous.data)
  }

  // 同日、同一会话的有效建议可复用十分钟，主动更新后不再采用旧聚合。
  // 仅共享有明确标记的历史回退，保留来源日期。下拉刷新总是重新读。
  if (!forceRefresh && url === '/api/v1/ai/recommendation/today' && needAuth) {
    const home = requestCache[generateCacheKey('GET', '/api/v1/dashboard/today-bundle', { mobile: true })]
    const rec = home?.data?.recommendation
    const currentAdvice = rec?.is_stale === false && (!rec.source_date || rec.source_date === requestDay)
    const earlierAdvice = rec?.is_stale === true && rec.source_date && rec.source_date < requestDay
    if (home?.day === requestDay && home.loginAt === loginAt && isFresh(home, earlierAdvice ? 30000 : 600000) &&
        rec?.requested_date === requestDay && (currentAdvice || earlierAdvice) && rec.summary &&
        Number(wx.getStorageSync('aiLastRefresh') || 0) <= home.timestamp) {
      return Promise.resolve(rec)
    }
  }

  // 以条目身份隔离失效前后的请求，旧响应不能重新填充已清理的缓存。
  const entry = { day: requestDay, loginAt, navigation: !!policy.navigation }
  const pending = dispatchRequest({ url, method: 'GET', data, needAuth }, session).then(result => {
    const fields = BUNDLE_FIELDS[url]
    if (fields && !fields.some(field => result?.[field] != null)) {
      throw new Error('聚合数据格式异常')
    }
    if (requestCache[cacheKey] === entry) {
      if ((!entry.navigation && policy.ttl === 0) || (policy.accept && !policy.accept(result))) delete requestCache[cacheKey]
      else {
        entry.data = result
        entry.timestamp = Date.now()
        entry.pending = null
        pruneCache()
      }
    }
    return result
  }).catch(err => {
    if (requestCache[cacheKey] === entry) {
      if (entry.navigation && err?.code !== 401 && err?.code !== 'SESSION_CHANGED') {
        entry.pending = null
        entry.error = { code: err?.code, message: err?.message || '数据暂不可用，请重试' }
        entry.timestamp = Date.now()
        pruneCache()
      } else delete requestCache[cacheKey]
    }
    throw err
  })

  entry.pending = pending
  requestCache[cacheKey] = entry

  return pending
}

/**
 * POST请求
 */
function post(url, data = {}, needAuth = true) {
  return request({
    url,
    method: 'POST',
    data,
    needAuth
  })
}

/**
 * 获取今日训练数据
 */
function getTodayTraining() {
  return get('/api/v1/training/today')
}

/**
 * 获取本周训练总结
 */
function getWeeklyTraining() {
  return get('/api/v1/training/weekly')
}

/**
 * 获取训练历史
 * @param {Object} params 查询参数
 * @param {String} params.start_date 开始日期
 * @param {String} params.end_date 结束日期
 * @param {Number} params.page 页码
 * @param {Number} params.page_size 每页数量
 */
function getTrainingHistory(params = {}) {
  return get('/api/v1/training/history', params)
}

/**
 * 获取指定日期的训练总结
 * @param {String} date 日期 YYYY-MM-DD
 */
function getDailySummary(date) {
  return get(`/api/v1/training/daily/${date}`)
}

/**
 * 获取今日AI建议
 */
function getTodayRecommendation(forceRefresh = false) {
  return get('/api/v1/ai/recommendation/today', {}, true, forceRefresh)
}

function chatWithAI(messages, context = null) {
  return request({
    url: '/api/v1/ai/chat',
    method: 'POST',
    data: { messages, ...(context ? { context } : {}) },
    timeout: 45000,
    expectedLoginAt: typeof getApp === 'function' && getApp()?.globalData?.loginAt,
    useCache: false
  })
}

/**
 * 获取指定日期的AI建议
 * @param {String} date 日期 YYYY-MM-DD
 */
function getRecommendation(date) {
  return get(`/api/v1/ai/recommendation/${date}`)
}

/**
 * 重新生成AI建议
 * @param {String} date 日期 YYYY-MM-DD
 * @param {String} provider AI模型（可选）
 */
function regenerateRecommendation(date, provider = null) {
  return request({
    url: '/api/v1/ai/regenerate',
    method: 'POST',
    data: provider ? { date, provider } : { date },
    timeout: 90000
  })
}

/**
 * 获取用户信息
 */
function getUserInfo(forceRefresh = false) {
  return get('/api/v1/user/profile', {}, true, forceRefresh)
}

/**
 * 更新用户信息
 * @param {Object} data 用户数据
 */
function updateUserInfo(data, expectedLoginAt = null) {
  return request({
    url: '/api/v1/user/profile',
    method: 'PUT',
    data,
    ...(expectedLoginAt ? { expectedLoginAt } : {})
  })
}

/**
 * 获取Polar授权状态
 */
function getPolarAuthStatus(forceRefresh = false) {
  return get('/api/v1/polar/status', {}, true, forceRefresh)
}

/**
 * 手动同步Polar数据
 */
function syncPolarData(days = 7) {
  return post('/api/v1/polar/sync', { days })
}

/**
 * 获取Dashboard今日数据（包含训练、睡眠、准备度、活动）
 */
function getDashboard() {
  return get('/api/v1/dashboard/today')
}

/**
 * 首页单请求聚合 BFF 接口（替代原 12 个分散并发请求）
 */
function getDashboardTodayBundle(forceRefresh = false) {
  return get('/api/v1/dashboard/today-bundle', { mobile: true }, true, forceRefresh)
}

/**
 * 趋势页单请求聚合 BFF 接口（替代原 16 个分散请求，支持 7/14/30 天）
 */
function getTrendsBundle(days = 7, forceRefresh = false) {
  return get('/api/v1/trends/bundle', { days, mobile: true }, true, forceRefresh)
}

/**
 * 获取综合趋势（包含 nutrition 五组数组）
 */
function getTrendsOverview(startDate, endDate) {
  return get('/api/v1/trends/overview', {
    start_date: startDate,
    end_date: endDate
  })
}

/**
 * 获取Oura睡眠数据
 * @param {Number} days 获取天数（默认7天）
 */
function getOuraSleep(days = 7) {
  return get('/api/v1/oura/sleep', { days })
}

/**
 * 获取Oura睡眠数据（分组版，支持多片段）
 * 返回按天分组的睡眠数据，包含主睡眠和午睡片段
 * @param {Number} days 获取天数（默认7天）
 */
function getOuraSleepGrouped(days = 7) {
  return get('/api/v1/oura/sleep/grouped', { days })
}

/**
 * 获取Oura准备度数据
 * @param {Number} days 获取天数（默认7天）
 */
function getOuraReadiness(days = 7) {
  return get('/api/v1/oura/readiness', { days })
}

/**
 * 获取Oura活动数据
 * @param {Number} days 获取天数（默认7天）
 */
function getOuraActivity(days = 7) {
  return get('/api/v1/oura/activity', { days })
}

/**
 * 获取Oura血氧数据
 * @param {Number} days 获取天数（默认7天）
 */
function getOuraSpo2(days = 7) {
  return get('/api/v1/oura/spo2', { days })
}

/**
 * 获取Oura压力数据
 * @param {Number} days 获取天数（默认7天）
 */
function getOuraStress(days = 7) {
  return get('/api/v1/oura/stress', { days })
}

/**
 * 获取Oura心率详情（包含最低心率时间点、恢复质量等）
 * @param {String} day 日期 YYYY-MM-DD
 */
function getOuraHeartrateDetail(day) {
  return get('/api/v1/oura/heartrate-detail', { day })
}

/**
 * 批量获取多天心率详情（单请求替代 N 次并发请求）
 */
function getOuraHeartrateDetailsBatch(days = 7) {
  return get('/api/v1/oura/heartrate-detail/batch', { days })
}

/**
 * 获取多天心率详情（优先批量接口，兼容回退旧逐日接口）
 * @param {Number} days 获取天数（默认7天）
 */
async function getOuraHeartrateDetails(days = 7) {
  try {
    const batch = await getOuraHeartrateDetailsBatch(days)
    if (Array.isArray(batch)) {
      return batch.filter(r => r && r.lowest_hr).sort((a, b) => String(a.day).localeCompare(String(b.day)))
    }
  } catch (err) {
    legacyFallback(err)
  }

  const today = new Date()
  const results = []
  // 旧服务按日读取，最多占用三个并发槽，给切页和拍照留出空间。
  let next = 0
  async function worker() {
    while (next < days) {
      const date = new Date(today)
      date.setDate(date.getDate() - next++)
      const day = formatLocalDate(date)
      const data = await get('/api/v1/oura/heartrate-detail', { day }).catch(legacyFallback)
      if (data?.lowest_hr) results.push({ day, ...data })
    }
  }
  try {
    await Promise.all([worker(), worker(), worker()])
  } finally {
    next = days
  }
  return results.sort((a, b) => a.day.localeCompare(b.day))
}

/**
 * 同步Oura数据
 */
function syncOuraData(days = 7, force = false) {
  return post('/api/v1/oura/sync', { days, force })
}

/**
 * 获取训练历史（用于趋势）
 * @param {Number} days 获取天数
 */
function getTrainingTrends(days = 7) {
  return get('/api/v1/training/history', { days })
}

// ========== 营养饮食相关 API ==========

/**
 * 上传餐食照片并分析
 * @param {String} filePath 图片临时路径
 * @param {String} mealType 餐次类型 breakfast/lunch/dinner/snack
 * 兼容第三个参数为 { mealTime, notes, loginAt, onProgress } 的调用。
 */
async function uploadMeal(filePath, mealType, mealTime, notes, options = {}) {
  if (mealTime && typeof mealTime === 'object' && !(mealTime instanceof Date)) {
    options = mealTime
    mealTime = options.mealTime
    notes = options.notes
  }
  // 只允许选择照片时的会话发送一次。静默续签或切换登录后不沿用旧照片。
  const session = await requestSession()
  const tokenUsed = session.accessToken
  if (!tokenUsed || getAccessToken(true) !== tokenUsed ||
      (options?.loginAt && options.loginAt !== session.loginAt)) {
    throw { code: 'SESSION_CHANGED', message: '登录已更新，请重新选择照片' }
  }
  return new Promise((resolve, reject) => {
    const base = routes.mediaBase()
    const epoch = routes.current()

    const task = wx.uploadFile({
      url: `${base}/api/v1/nutrition/upload`,
      filePath: filePath,
      name: 'image',
      formData: {
        meal_type: mealType,
        meal_time: typeof mealTime === 'string' && mealTime ? mealTime : formatLocalDateTime(mealTime || new Date()),
        notes: notes || ''
      },
      header: {
        'Authorization': `Bearer ${tokenUsed}`
      },
      timeout: 120000, // 保留弱网传图预算，服务端保存后异步识图。
      success(res) {
        if (base === config.DIRECT_API_BASE_URL && res.statusCode >= 500) routes.failed(epoch)
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try {
            const data = JSON.parse(res.data)
            resolve(data)
          } catch (e) {
            reject({ code: -1, message: '解析响应失败' })
          }
        } else if (res.statusCode === 401) {
          // 过期时仅恢复登录。无法证明两次登录属同一人，禁止自动重传。
          const error = { code: 401, message: '登录已过期，请重新选择照片' }
          if (getAccessToken(true) !== tokenUsed) return reject(error)
          refreshAuthenticationAfter401(tokenUsed).then(() => reject(error), reject)
        } else {
          let errorData = {}
          try {
            errorData = JSON.parse(res.data)
          } catch (e) {}
          reject(createRequestError({
            statusCode: res.statusCode,
            data: errorData,
            header: res.header || {}
          }))
        }
      },
      fail(err) {
        if (base === config.DIRECT_API_BASE_URL && !/abort|file not found/i.test(err.errMsg || '')) routes.failed(epoch, err)
        console.warn('[Upload] 连接未完成')
        // 提供更详细的错误信息
        let errorMessage = '网络请求失败'
        if (err.errMsg) {
          if (err.errMsg.includes('timeout')) {
            errorMessage = '上传结果暂未确认，请稍后刷新饮食记录。'
          } else if (err.errMsg.includes('abort')) {
            errorMessage = '上传被中断'
          } else if (err.errMsg.includes('ssl') || err.errMsg.includes('certificate')) {
            errorMessage = '网络安全连接失败，请检查网络'
          }
        }
        reject({
          code: err.errMsg && err.errMsg.includes('timeout') ? 'TIMEOUT' : -1,
          message: errorMessage,
          detail: err.errMsg
        })
      }
    })
    if (options && typeof options.onProgress === 'function' && typeof task?.onProgressUpdate === 'function') {
      task.onProgressUpdate(options.onProgress)
    }
  })
}

/**
 * 获取饮食记录列表
 */
function getMeals(params = {}, { pairedRead = false, onTimingHeaders, timeout, alternateRead } = {}) {
  // 首屏和上传后的状态核对自行控制请求次数，跳过底层自动重连。
  return request({
    url: '/api/v1/nutrition/meals', method: 'GET', data: params, needAuth: true,
    pairedRead, onTimingHeaders, timeout, alternateRead
  })
}

/**
 * 获取单条饮食记录详情
 */
function getMealDetail(mealId) {
  return request({ url: `/api/v1/nutrition/meals/${mealId}`, method: 'GET', data: {}, needAuth: true })
}

// 只为列表中主动点开的已完成记录短暂复用。状态轮询、分享入口、刷新均绕过此缓存。
function openMealRead(mealId) {
  return get(`/api/v1/nutrition/meals/${mealId}`, {}, true, false, {
    ttl: 30000,
    accept: meal => String(meal?.id) === String(mealId) &&
      meal.analysis_status === 'completed' &&
      meal.recommendation_status === 'completed' &&
      (!meal.recipes_status || meal.recipes_status === 'completed')
  })
}

/**
 * 查询餐食核心分析与未来饮食建议的异步状态。
 * 每次都跳过缓存，避免轮询读到旧状态。
 */
function getMealAnalysisStatus(mealId, {
  includeMeal = false, seenPreview = false, waitMs = 0, watchRecipes = false,
  seenRecommendation = false, watchList = false, timeout = config.REQUEST_TIMEOUT
} = {}) {
  const safeWaitMs = Math.min(4000, Math.max(0, Number(waitMs) || 0))
  return request({
    url: `/api/v1/nutrition/meals/${mealId}/analysis-status`,
    method: 'GET',
    data: watchRecipes ? {
      watch_recipes: true, wait_ms: safeWaitMs, seen_recommendation: seenRecommendation
    } : includeMeal || watchList ? {
      ...(includeMeal ? { include_meal: true } : {}), wait_ms: safeWaitMs, ...(seenPreview ? { seen_preview: true } : {})
    } : {},
    // 进度页自行安排下次检查，临时断网不弹出连续的失败提示。
    pairedRead: includeMeal || watchRecipes || watchList,
    timeout,
    needAuth: true
  })
}

/**
 * 只生成饮食建议，不重复上传图片或重新执行识图。
 * 普通失败重试不传 force；只有用户明确重新生成时才传 force=true。
 */
function requestMealRecommendations(mealId, force = false) {
  const forceQuery = force ? '?force=true' : ''
  return request({
    url: `/api/v1/nutrition/meals/${mealId}/recommendations${forceQuery}`,
    method: 'POST',
    data: {},
    timeout: 30000
  })
}

/**
 * 删除饮食记录
 */
function deleteMeal(mealId) {
  return request({
    url: `/api/v1/nutrition/meals/${mealId}`,
    method: 'DELETE'
  })
}

/**
 * 重新分析饮食记录
 */
function reanalyzeMeal(mealId) {
  return request({
    url: `/api/v1/nutrition/meals/${mealId}/reanalyze`,
    method: 'POST',
    data: {},
    timeout: 120000
  })
}

/**
 * 按需生成餐食分享海报。普通生成允许服务端复用缓存，只有用户明确
 * 选择重新生成时才传 force=true。
 */
function generateMealPoster(mealId, force = false) {
  const forceQuery = force ? '?force=true' : ''
  return request({
    url: `/api/v1/nutrition/meals/${mealId}/poster${forceQuery}`,
    method: 'POST',
    data: {},
    timeout: 120000
  })
}

/**
 * 获取每日营养总结
 */
function getNutritionDaily(date, recentCards = false, onTimingHeaders) {
  const url = `/api/v1/nutrition/daily/${date}`
  // 附带临时媒体地址的冷读结果不进入普通汇总缓存。
  // 汇总保留完整等待窗口，避免两个请求同时在第 4 秒断开再重连。
  return recentCards
    ? request({ url, data: { recent_cards: true, fast_view: true }, pairedRead: true, alternateRead: true, onTimingHeaders })
    : get(url)
}

// 别名，兼容旧代码
const getNutritionDailySummary = getNutritionDaily

/**
 * 获取每周营养趋势
 */
function getNutritionWeekly() {
  return get('/api/v1/nutrition/weekly')
}

module.exports = {
  request,
  get,
  post,
  resolveApiUrl,
  // 缓存工具
  clearAllCache,
  clearCache,
  getTodayTraining,
  getWeeklyTraining,
  getTrainingHistory,
  getTrainingTrends,
  getDailySummary,
  getTodayRecommendation,
  chatWithAI,
  invalidateAICache,
  getRecommendation,
  regenerateRecommendation,
  getUserInfo,
  updateUserInfo,
  getPolarAuthStatus,
  syncPolarData,
  getDashboard,
  legacyFallback,
  getDashboardTodayBundle,
  getTrendsBundle,
  getTrendsOverview,
  getOuraSleep,
  getOuraSleepGrouped,
  getOuraReadiness,
  getOuraActivity,
  getOuraSpo2,
  getOuraStress,
  getOuraHeartrateDetail,
  getOuraHeartrateDetailsBatch,
  getOuraHeartrateDetails,
  syncOuraData,
  // 营养饮食
  uploadMeal,
  getMeals,
  getMealDetail,
  openMealRead,
  getMealAnalysisStatus,
  requestMealRecommendations,
  deleteMeal,
  reanalyzeMeal,
  generateMealPoster,
  getNutritionDaily,
  getNutritionDailySummary,
  getNutritionWeekly
}
