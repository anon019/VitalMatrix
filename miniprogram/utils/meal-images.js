// 默认只在内存中复用。用户开启后另存当日最多三张小图，原图和签名地址始终不落盘。
const { formatLocalDate } = require('./date.js')
const { readSnapshot, writeSnapshot, removeSnapshot } = require('./swr-cache.js')
const { getAuthSession, isAuthSessionValid } = require('./auth.js')
const { PREVIEW_LOGIN_KEY: OPT_IN, PREVIEW_SNAPSHOT: LOCAL } = require('./config.js')
const MAX_AGE = 30 * 60 * 1000
let recent = null
let generation = 0
let preload = null

function activePreload(loginAt) {
  if (!preload) return null
  const age = Date.now() - preload.at
  if (!loginAt || loginAt !== preload.loginAt || preload.day !== formatLocalDate() ||
    age < 0 || age >= (preload.errorCode ? 10000 : 60000)) preload = null
  return preload
}

// 首页只预取一次。切换到饮食时接管同一个请求。
function prime(loginAt, load) {
  if (!loginAt || read(loginAt) || activePreload(loginAt)) return
  const entry = { loginAt, day: formatLocalDate(), at: Date.now() }
  preload = entry
  entry.pending = load().then(result => {
    entry.result = result
    return result
  }).catch(error => {
    entry.errorCode = error?.code || 'INVALID'
    // 切页前已失败的预取也计入本轮次数，避免遇到限流再发一次。
    return null
  })
}

function take(loginAt) {
  // 已完成但过了 60 秒的预取只当作同会话占位。没有完成的请求和异日卡片直接丢弃。
  const previous = preload
  const entry = activePreload(loginAt)
  preload = null
  if (!entry && loginAt && loginAt === previous?.loginAt && previous.day === formatLocalDate() &&
      Array.isArray(previous.result?.meals) && previous.result.meals.length) {
    const age = Date.now() - previous.at
    if (age >= 60000 && age < MAX_AGE) return { stale: previous.result.meals }
  }
  return entry
}

function read(loginAt) {
  if (!loginAt || !recent || recent.loginAt !== loginAt || recent.day !== formatLocalDate()) return null
  const age = Date.now() - recent.at
  return recent.images.size && age >= 0 && age < MAX_AGE ? recent.images : null
}

const JPEG = 'data:image/jpeg;base64,'
function valid(src) {
  return typeof src === 'string' && src.startsWith(JPEG) &&
    src.length > JPEG.length && src.length <= JPEG.length + 8192
}

function localEnabled(loginAt) {
  try {
    const allowed = wx.getStorageSync(OPT_IN)
    if (!allowed || (loginAt && loginAt !== allowed)) return false
    const session = getAuthSession()
    return session?.loginAt === allowed && isAuthSessionValid(session)
  } catch {
    return false
  }
}

function setLocalEnabled(enabled) {
  if (!enabled) {
    removeSnapshot(LOCAL)
    wx.removeStorageSync(OPT_IN)
    return
  }
  const session = getAuthSession()
  if (!session?.loginAt || !isAuthSessionValid(session)) throw new Error('登录已失效')
  wx.setStorageSync(OPT_IN, session.loginAt)
  if (read(session.loginAt)) persistTop(recent)
}

function persistTop(entry) {
  const items = entry?.top.map(id => [id, entry.images.get(id)]).filter(([, src]) => valid(src))
  if (items?.length) writeSnapshot(LOCAL, { loginAt: entry.loginAt, items })
  else removeSnapshot(LOCAL)
}

// 不延长缓存时间。与同一会话的当日文字快照按 ID 配对，网络请求继续刷新。
function localPreviews(loginAt) {
  if (!loginAt || !localEnabled(loginAt)) return null
  const saved = readSnapshot(LOCAL)
  if (saved?.loginAt !== loginAt || !Array.isArray(saved.items)) {
    removeSnapshot(LOCAL)
    return null
  }
  const items = saved.items.slice(0, 3).filter(pair =>
    Array.isArray(pair) && typeof pair[0] === 'string' && valid(pair[1]))
  return items.length ? new Map(items) : null
}

function pruneLocal() {
  try {
    const loginAt = wx.getStorageSync(OPT_IN)
    if (!loginAt) return
    if (!localEnabled(loginAt)) setLocalEnabled(false)
    else if (readSnapshot(LOCAL)?.loginAt !== loginAt) removeSnapshot(LOCAL)
  } catch { /* 本机存储不可用不影响冷启动 */ }
}

function save(loginAt, meals) {
  if (!loginAt) return
  const images = new Map()
  for (const item of meals.slice(0, 10)) {
    if (valid(item.thumbnail_path)) images.set(String(item.id), item.thumbnail_path)
  }
  const top = meals.slice(0, 3).map(item => String(item.id))
  recent = images.size ? { loginAt, images, top, at: Date.now(), day: formatLocalDate() } : null
  if (localEnabled(loginAt)) persistTop(recent)
}

function clear({ keepRecent = false } = {}) {
  generation++
  preload = null
  if (keepRecent) return
  recent = null
  removeSnapshot(LOCAL)
}

module.exports = {
  read, save, clear, valid, prime, take, version: () => generation,
  localEnabled, setLocalEnabled, localPreviews, pruneLocal
}
