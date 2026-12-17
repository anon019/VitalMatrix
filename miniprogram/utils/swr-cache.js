/**
 * 轻量级 SWR（Stale-While-Revalidate）本地快照缓存
 * 用于冷启动首帧瞬开展示上次有效数据，随后后台静默拉新更新。
 */
const { formatLocalDate } = require('./date.js')
const SNAPSHOT_PREFIX = 'swrSnap:v2:'
const pendingWrites = new Map()
// 与请求缓存同时失效，防止修改资料或饮食时，较早发出的读取又写回磁盘。
const versions = new Map()
let sequence = 0
let clearedAt = 0
function snapshotVersion(key) {
  return versions.get(key) || clearedAt
}
const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000 // 24小时

function readSnapshot(key, maxAgeMs = DEFAULT_MAX_AGE_MS, loginAt) {
  try {
    if (typeof wx === 'undefined' || typeof wx.getStorageSync !== 'function') return null
    const entry = pendingWrites.get(key) || wx.getStorageSync(`${SNAPSHOT_PREFIX}${key}`)
    if (!entry || typeof entry !== 'object' || !entry.timestamp) return null
    if (loginAt && entry.loginAt !== loginAt) return null
    const age = Date.now() - entry.timestamp
    if (!Number.isFinite(age) || age < 0 || age > maxAgeMs || entry.day !== formatLocalDate()) return null
    return entry.data ?? null
  } catch (error) {
    return null
  }
}

// 在下一轮事件循环保存，先让首帧 setData 出队。取消失效写入，避免退出后写回。
function writeSnapshot(key, data, loginAt) {
  const entry = { timestamp: Date.now(), day: formatLocalDate(), data }
  if (loginAt) entry.loginAt = loginAt
  pendingWrites.set(key, entry)
  setTimeout(() => {
    if (pendingWrites.get(key) !== entry) return
    pendingWrites.delete(key)
    try {
      wx.setStorageSync(`${SNAPSHOT_PREFIX}${key}`, entry)
    } catch (error) {
      // 存储空间不足时仍可使用当前页面。
    }
  }, 0)
}

function removeSnapshot(key) {
  versions.set(key, ++sequence)
  pendingWrites.delete(key)
  try {
    if (typeof wx === 'undefined' || typeof wx.removeStorageSync !== 'function') return
    wx.removeStorageSync(`${SNAPSHOT_PREFIX}${key}`)
  } catch (error) {}
}

function clearSnapshots() {
  clearedAt = ++sequence
  versions.clear()
  pendingWrites.clear()
  try {
    if (typeof wx === 'undefined' || typeof wx.getStorageInfoSync !== 'function') return
    const info = wx.getStorageInfoSync() || {}
    const keys = Array.isArray(info.keys) ? info.keys : []
    keys.forEach(k => {
      if (k.startsWith('swrSnap:')) wx.removeStorageSync(k)
    })
  } catch (error) {}
}

module.exports = {
  SNAPSHOT_PREFIX,
  snapshotVersion,
  readSnapshot,
  writeSnapshot,
  removeSnapshot,
  clearSnapshots,
  clearAllSnapshots: clearSnapshots
}
