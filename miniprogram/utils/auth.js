/**
 * 小程序固定主用户静默认证。
 *
 * 微信 code 只在内存中使用一次；认证结果以单个 session 对象原子写入，
 * 不保存 Web 密码、OpenID，也不在客户端写死用户 ID。
 */
const config = require('./config.js')
const routes = require('./api-route.js')

const BUSINESS_STORAGE_KEYS = [
  'lastRefreshTime',
  'trendsLastRefresh',
  'nutritionLastRefresh',
  'nutritionNeedsRefresh',
  'aiLastRefresh',
  'settingsLastRefresh'
]

const BUSINESS_STORAGE_PREFIXES = ['mealPoster:', 'swrSnap:']
let authenticationPromise = null
let _sessionCache

function invalidateSessionCache() {
  _sessionCache = undefined
}

function cacheSession(key, stored) {
  const session = stored && typeof stored === 'object' ? Object.freeze({
    ...stored,
    accessToken: stored.access_token || stored.accessToken || '',
    expiresIn: Number(stored.expires_in || stored.expiresIn || 0),
    authMode: stored.auth_mode || stored.authMode || '',
    loginAt: Number(stored.login_at || stored.loginAt || 0),
    expiresAt: Number(stored.expires_at || stored.expiresAt || 0)
  }) : null
  _sessionCache = { key, session }
  return session
}

function removeStorageKeys(keys) {
  keys.forEach(key => wx.removeStorageSync(key))
}

function clearLegacyAuthenticationStorage() {
  invalidateSessionCache()
  removeStorageKeys([
    config.TOKEN_KEY,
    config.USER_INFO_KEY,
    config.USER_ID_KEY,
    config.AUTH_MODE_KEY,
    config.LEGACY_AUTH_MODE_KEY,
    config.AUTH_SESSION_KEY
  ])
}

function clearPersistentBusinessCache() {
  removeStorageKeys(BUSINESS_STORAGE_KEYS)

  if (typeof wx.getStorageInfoSync !== 'function') return
  const storageInfo = wx.getStorageInfoSync() || {}
  const keys = Array.isArray(storageInfo.keys) ? storageInfo.keys : []
  keys.forEach(key => {
    if (BUSINESS_STORAGE_PREFIXES.some(prefix => key.startsWith(prefix))) {
      wx.removeStorageSync(key)
    }
  })
}

/**
 * v2 迁移只删除已知认证键与业务缓存，不调用 clearStorage，避免影响
 * 用户尚未上传的本地草稿或其他无关本地状态。
 */
function migrateAuthStorage() {
  const currentVersion = Number(wx.getStorageSync(config.AUTH_STORAGE_VERSION_KEY) || 0)
  if (currentVersion === config.AUTH_STORAGE_VERSION) return false

  clearLegacyAuthenticationStorage()
  clearPersistentBusinessCache()
  wx.setStorageSync(config.AUTH_STORAGE_VERSION_KEY, config.AUTH_STORAGE_VERSION)
  console.log(`[Auth] 本地认证存储已迁移到 v${config.AUTH_STORAGE_VERSION}`)
  return true
}

function getAuthSession(refresh = false) {
  const key = config.AUTH_SESSION_KEY
  // 全局登录已建立但缺少登录时间时无法确认会话归属，交接本地照片等敏感数据前重新核对。
  const app = typeof getApp === 'function' && getApp()?.globalData
  const bound = !app?.isLoggedIn || (app.loginAt && app.loginAt === _sessionCache?.session?.loginAt)
  if (!refresh && bound && _sessionCache?.key === key) return _sessionCache.session
  return cacheSession(key, wx.getStorageSync(key))
}

// 首帧只允许展示同一有效登录的快照，续签中或认证失败时等待统一认证入口。
function hasReadSession(session = getAuthSession()) {
  const app = typeof getApp === 'function' && getApp()?.globalData
  return Boolean(session?.loginAt && isAuthSessionValid(session) && !app?.authError &&
    (app?.isLoggedIn !== false || app.isLoggingIn) &&
    (!app?.loginAt || app.loginAt === session.loginAt))
}

function isAuthSessionValid(session = getAuthSession()) {
  if (!session || !session.accessToken) return false
  if (session.authMode !== config.AUTH_MODE) return false

  const expiresAt = Number(session.expiresAt || 0)
  return expiresAt > Date.now() + config.AUTH_EXPIRY_SKEW_MS
}

function getAccessToken(refresh = false) {
  const session = getAuthSession(refresh)
  return session && session.accessToken ? session.accessToken : ''
}

function clearAuthSession() {
  clearPreviewPermission()
  clearLegacyAuthenticationStorage()
}

function clearPreviewPermission() {
  require('./swr-cache.js').removeSnapshot(config.PREVIEW_SNAPSHOT)
  wx.removeStorageSync(config.PREVIEW_LOGIN_KEY)
}

function createAuthError(statusCode, data = {}, header = {}) {
  const backendMessage = data?.detail || data?.message || ''
  const retryAfter = header['Retry-After'] || header['retry-after'] || ''
  const rateLimitMessage = retryAfter
    ? `操作过于频繁，请 ${retryAfter} 秒后重试`
    : '操作过于频繁，请稍后重试'
  const messages = {
    401: '登录状态异常，请稍后重试',
    403: '当前微信账号未获授权',
    422: '认证请求结构错误，请联系开发者',
    429: rateLimitMessage,
    500: '服务端异常，请稍后重试',
    502: '这次登录没有收到有效响应，请稍后重试',
    503: '服务暂不可用'
  }

  return {
    code: statusCode,
    statusCode,
    data,
    retryAfter,
    message: messages[statusCode] || backendMessage || '数据连接失败，请稍后重试'
  }
}

function getWechatCode() {
  return new Promise((resolve, reject) => {
    wx.login({
      success(result) {
        if (!result.code) {
          reject({ code: 'WECHAT_LOGIN_FAILED', message: '微信静默登录失败，请稍后重试' })
          return
        }
        resolve(result.code)
      },
      fail(error) {
        reject({
          code: 'WECHAT_LOGIN_FAILED',
          message: '微信静默登录失败，请稍后重试',
          detail: error.errMsg || ''
        })
      }
    })
  })
}

function exchangeWechatCode(code) {
  const base = routes.writeBase()
  const epoch = routes.current()
  return new Promise((resolve, reject) => {
    wx.request({
      url: `${base}/api/v1/auth/miniprogram-login`,
      method: 'POST',
      ...(base === config.DIRECT_API_BASE_URL ? { enableHttp2: true } : {}),
      data: { code },
      header: { 'Content-Type': 'application/json' },
      timeout: config.REQUEST_TIMEOUT,
      success(response) {
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(response.data)
          return
        }
        if (base === config.DIRECT_API_BASE_URL && response.statusCode >= 500) routes.failed(epoch)
        reject(createAuthError(response.statusCode, response.data, response.header || {}))
      },
      fail(error) {
        if (base === config.DIRECT_API_BASE_URL) routes.failed(epoch, error)
        const isTimeout = /timeout/i.test(error.errMsg || '')
        reject({
          code: isTimeout ? 'TIMEOUT' : -1,
          message: isTimeout ? '微信认证响应超时，请稍后重试' : '网络连接失败，请稍后重试',
          detail: error.errMsg || ''
        })
      }
    })
  })
}

function saveAuthSession(response) {
  if (!response?.access_token || response.auth_mode !== config.AUTH_MODE) {
    throw {
      code: 'INVALID_AUTH_RESPONSE',
      message: '认证响应异常，请稍后重试'
    }
  }

  const expiresIn = Math.max(0, Number(response.expires_in || 0))
  if (!expiresIn) {
    throw {
      code: 'INVALID_AUTH_RESPONSE',
      message: '认证有效期异常，请稍后重试'
    }
  }

  const loginAt = Date.now()
  const storedSession = {
    access_token: response.access_token,
    expires_in: expiresIn,
    auth_mode: response.auth_mode,
    login_at: loginAt,
    expires_at: loginAt + expiresIn * 1000
  }

  // 单 key 写入，避免 token 与过期时间只更新一半。
  clearPreviewPermission()
  wx.setStorageSync(config.AUTH_SESSION_KEY, storedSession)
  cacheSession(config.AUTH_SESSION_KEY, storedSession)
  removeStorageKeys([
    config.TOKEN_KEY,
    config.USER_INFO_KEY,
    config.USER_ID_KEY,
    config.AUTH_MODE_KEY,
    config.LEGACY_AUTH_MODE_KEY
  ])

  return {
    accessToken: storedSession.access_token,
    expiresIn: storedSession.expires_in,
    authMode: storedSession.auth_mode,
    loginAt: storedSession.login_at,
    expiresAt: storedSession.expires_at,
    userId: response.user_id || '',
    isNewUser: response.is_new_user === true
  }
}

async function performSilentLogin() {
  let lastError = null

  // 仅在微信未发出 code 或服务明确判定 code 失效时再取一次。
  // 共用一次线路探测。认证 POST 未知结果、限流和拒绝授权都不重发。
  const route = routes.prepareLogin()
  const started = Date.now()
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const [code] = await Promise.all([getWechatCode(), route])
      const response = await exchangeWechatCode(code)
      return saveAuthSession(response)
    } catch (error) {
      lastError = error
      if (attempt === 1) throw error
      if (error?.code === 'WECHAT_LOGIN_FAILED' && Date.now() - started < 2500 &&
          !/cancel|denied|refuse|appid|not logged|未登录|拒绝|取消/i.test(error.detail || '')) {
        await new Promise(resolve => setTimeout(resolve, 320))
      } else if (error?.code !== 401) throw error
      console.warn('[Auth] 微信 code 无效，重新获取一次')
    }
  }

  throw lastError
}

/**
 * 全局唯一认证入口。多个页面和 401 刷新始终等待同一个 Promise。
 */
function ensureAuthenticated(options = {}) {
  const { force = false } = options
  const session = getAuthSession()
  if (!force && isAuthSessionValid(session)) return Promise.resolve(session)
  if (authenticationPromise) return authenticationPromise

  if (force || session) clearAuthSession()

  const promise = performSilentLogin().finally(() => {
    if (authenticationPromise === promise) authenticationPromise = null
  })
  authenticationPromise = promise
  return promise
}

module.exports = {
  migrateAuthStorage,
  clearPersistentBusinessCache,
  clearAuthSession,
  getAuthSession,
  hasReadSession,
  invalidateSessionCache,
  getAccessToken,
  isAuthSessionValid,
  ensureAuthenticated
}
