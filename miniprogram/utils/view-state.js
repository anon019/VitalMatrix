// 页面模型仅包含 JSON 数据。按顶层字段比较，避免重复序列化整份图表、触发组件重绘。
function sameValue(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length &&
    keys.every(key => Object.prototype.hasOwnProperty.call(b, key) && sameValue(a[key], b[key]))
}

function updateView(page, model, callback) {
  if (page._isActive === false) return
  const patch = {}
  for (const key of Object.keys(model)) {
    if (!sameValue(page.data[key], model[key])) patch[key] = model[key]
  }
  if (Object.keys(patch).length) page.setData(patch, callback)
  else if (callback) callback()
}

function lightHaptic() {
  try { wx.vibrateShort({ type: 'light' }) } catch (error) {}
}

// 先保存不含个人数据的初始视图，再一次提交日期和同会话快照。
// 认证尚未完成时仍走统一入口，避免旧快照出现在新账号下。
function loadWithSnapshot(page, key, paint, refresh, options) {
  const auth = require('./auth.js')
  const { readSnapshot } = require('./swr-cache.js')
  const { loadPageAfterAuthentication } = require('./page-auth.js')
  page._initialView = { ...page.data }
  const session = auth.getAuthSession()
  const loginAt = auth.hasReadSession(session) && session.loginAt
  const snapshot = loginAt && readSnapshot(key, undefined, loginAt)
  if (snapshot) {
    page._viewLoginAt = loginAt
    page._hasLoadedOnce = true
  }
  paint(snapshot || null)
  return loadPageAfterAuthentication(page, authenticatedAt => {
    if (authenticatedAt && authenticatedAt !== loginAt) {
      const restored = readSnapshot(key, undefined, authenticatedAt)
      if (restored) {
        page._hasLoadedOnce = true
        paint(restored)
      }
    }
    return refresh(authenticatedAt)
  }, options)
}

module.exports = { updateView, lightHaptic, loadWithSnapshot }
