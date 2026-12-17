// 研究接口沿用现有 JWT 请求层；状态与授权链接不进入十分钟 GET 缓存。
const { request, get, clearCache } = require('./request.js')
const { getResearchClock, shiftResearchDay } = require('./date.js')
const RECENT_MS = 30000

function getResearchCatalog(view, force = false, navigation = false) {
  const url = '/api/v1/research/catalog'
  if (!view) return request({ url })
  if (force && view === 'quality') {
    clearCache(url)
    return request({ url, data: { view, fresh: true } })
  }
  return get(url, { view }, true, force, {
    ttl: RECENT_MS, navigation,
    accept: value => Array.isArray(value?.datasets) && !!value.connections
  })
}

function getResearchDays(start, end, { qualityOnly = false, force = false, navigation = false } = {}) {
  const url = '/api/v1/research/days'
  if (!qualityOnly) return request({ url, data: { start, end } })
  return get(url, { start, end, quality_only: true }, true, force, {
    ttl: RECENT_MS, navigation, accept: value => Array.isArray(value?.days)
  })
}

function getJournalRecords(start, end, offset = 0, { recent = false, force = false, navigation = false } = {}) {
  const url = '/api/v1/research/records/journal'
  const data = { start, end, limit: 50, offset }
  if (!recent || offset) return request({ url, data })
  return get(url, data, true, force, {
    ttl: RECENT_MS, navigation, accept: value => Array.isArray(value?.records)
  })
}

// 用户点开才并行加载分包和首屏。实时状态只交接一次，授权和写入不预取。
let opening = false
function openResearch(page) {
  if (opening || !['data-sources', 'data-quality', 'health-journal'].includes(page)) return
  opening = true
  wx.navigateTo({
    url: `/packageResearch/${page}/${page}`,
    complete() { opening = false }
  })
  if (!getApp().globalData.isLoggedIn) return
  const day = getResearchClock().day
  if (page === 'health-journal') {
    getJournalRecords(shiftResearchDay(day, -29), day, 0, { recent: true, navigation: true }).catch(() => {})
  } else if (page === 'data-quality') {
    getResearchDays(shiftResearchDay(day, -6), day, { qualityOnly: true, navigation: true }).catch(() => {})
    getResearchCatalog('quality', false, true).catch(() => {})
  } else {
    getResearchCatalog('sources', false, true).catch(() => {})
    getOuraStatus(true).catch(() => {})
  }
}

function getOuraStatus(navigation = false) {
  return get('/api/v1/oura/status', {}, true, false, { ttl: 0, navigation })
}

function getOuraAuthUrl() {
  return request({ url: '/api/v1/oura/auth-url' })
}

function syncOura(days = 7) {
  if (!Number.isInteger(days) || days < 1 || days > 30) {
    return Promise.reject(new Error('同步范围必须为 1 至 30 天'))
  }
  return request({
    url: `/api/v1/oura/sync?days=${days}&force=false`,
    method: 'POST', data: {}, timeout: 120000
  })
}

function newOperationId() {
  return `mp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
}

// 在发请求前持久化整个操作，超时、页面离开和应用重启后仍可重用原内容与 ID。
// 调用方只传事实内容；内容改变或修正历史版本时即为一次新操作。
const saves = new Map()
function saveJournal(scope, content) {
  const signature = JSON.stringify(content)
  const inFlight = saves.get(scope)
  if (inFlight) {
    if (inFlight.signature === signature) return inFlight.promise
    return Promise.reject(new Error('上一条记录仍在保存，请稍候'))
  }
  const key = `researchPending:${scope}`
  let pending = wx.getStorageSync(key)
  if (!pending || pending.signature !== signature) {
    pending = { signature, payload: { ...content, external_id: newOperationId() } }
    wx.setStorageSync(key, pending)
  }
  const promise = request({ url: '/api/v1/research/journal', method: 'POST', data: JSON.parse(JSON.stringify(pending.payload)) })
    .then(result => {
      wx.removeStorageSync(key)
      clearCache?.('/api/v1/research')
      clearCache?.('/api/v1/dashboard')
      return result
    }).catch(error => {
      if (error.code === 409) {
        wx.removeStorageSync(key)
        clearCache?.('/api/v1/research')
      }
      throw error
    }).finally(() => {
      if (saves.get(scope)?.promise === promise) saves.delete(scope)
    })
  saves.set(scope, { signature, promise })
  return promise
}

function getPendingJournal(scope) {
  return wx.getStorageSync(`researchPending:${scope}`)?.payload || null
}

function needsMaterialization(days) {
  return days.some(day => day.materialized === false || day.stale === true)
}

// 可见页面最多等待一分钟；只有尚未整理/旧结果才轮询，绝不重传事实或触发设备同步。
function createDaysObserver({ range, onUpdate, onError, load = getResearchDays }) {
  let generation = 0
  let visible = false
  let timer = null
  let deadline = 0
  let pending = null
  function stop() {
    visible = false
    generation++
    clearTimeout(timer)
    timer = null
    pending = null
  }
  function refresh(force = true) {
    if (!visible) return Promise.resolve()
    if (pending) return pending
    clearTimeout(timer)
    timer = null
    const current = generation
    const { start, end } = range()
    const promise = Promise.resolve().then(() => {
      if (!visible || current !== generation) return null
      return load(start, end, { qualityOnly: true, force })
    }).then(result => {
      if (!visible || current !== generation) return
      if (!Array.isArray(result?.days)) throw new Error('每日数据格式暂不兼容，请稍后刷新')
      const waiting = needsMaterialization(result.days)
      const expired = Date.now() + 5000 > deadline
      onUpdate(result.days, { waiting, expired: waiting && expired })
      if (waiting && !expired) timer = setTimeout(refresh, 5000)
    }).catch(error => {
      if (visible && current === generation) onError(error)
    }).finally(() => {
      if (pending === promise) pending = null
    })
    pending = promise
    return promise
  }
  function start(force = false) {
    stop()
    visible = true
    deadline = Date.now() + 60000
    return refresh(force)
  }
  return { start, refresh, stop }
}

module.exports = {
  getResearchCatalog, getResearchDays, getJournalRecords, openResearch,
  getOuraStatus, getOuraAuthUrl, syncOura, saveJournal, getPendingJournal,
  createDaysObserver, needsMaterialization
}
