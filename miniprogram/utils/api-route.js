// 仅在两个固定 HTTPS 域名间选择。登录凭证、请求体和签名 URL 都不写入线路状态。
const config = require('./config.js')
const BACKOFF_MS = [3000, 15000, 60000, 300000]
let enabled = false
let verified = false
let uncertain = false
let failures = 0
let retryAt = 0
let generation = 0
let checking = null

function reset() {
  generation++
  verified = false
  uncertain = false
  failures = 0
  retryAt = 0
  checking = null
}

function start() {
  if (enabled || !config.DIRECT_API_BASE_URL) return
  enabled = true
  if (typeof wx.onNetworkStatusChange === 'function') wx.onNetworkStatusChange(reset)
}

function available() {
  return enabled && Date.now() >= retryAt
}

function directReady() {
  return available() && verified
}

function canWaitForList() {
  return available() && !uncertain
}

function current() {
  return generation
}

function succeeded(epoch, header) {
  if (epoch !== generation || !available()) return
  if (Object.keys(header || {}).some(key =>
    key.toLowerCase() === 'x-health-route' && header[key] === 'direct')) {
    verified = true
    uncertain = false
    failures = 0
  }
}

function domainRejected(error) {
  return /url not in domain list/i.test(error?.errMsg || '')
}

function failed(epoch, error) {
  if (epoch !== generation) return
  const index = domainRejected(error) ? BACKOFF_MS.length - 1 : Math.min(failures, BACKOFF_MS.length - 1)
  reset()
  failures = index + 1
  uncertain = true
  retryAt = Date.now() + BACKOFF_MS[index]
}

// 首次登录时与 wx.login 并行检查。探测失败也不允许同一个微信 code 发往两条线路。
function prepareLogin() {
  if (!available() || verified) return Promise.resolve()
  if (checking) return checking
  const epoch = current()
  const pending = new Promise(resolve => {
    // 微信 code 最多等待 600 毫秒。迟到的就绪响应仍可帮助下一次读取选路。
    const timer = setTimeout(() => finish(), 600)
    const finish = error => {
      clearTimeout(timer)
      if (epoch === current() && !verified) {
        // 探测超时不能代替业务请求判定线路不可用。此时首屏同步启动原站兜底。
        if (domainRejected(error)) failed(epoch, error)
        else uncertain = true
      }
      resolve()
    }
    try {
      wx.request({
        url: config.DIRECT_API_BASE_URL + '/ready', method: 'GET', timeout: 3500, enableHttp2: true,
        success(res) {
          if (res.statusCode === 200 && res.data?.status === 'ready') succeeded(epoch, res.header)
          finish()
        },
        fail: finish
      })
    } catch (error) { finish(error) }
  })
  checking = pending
  return pending.finally(() => { if (checking === pending) checking = null })
}

function writeBase() {
  return directReady() ? config.DIRECT_API_BASE_URL : config.API_BASE_URL
}

function mediaBase() {
  return config.DIRECT_MEDIA_ENABLED ? writeBase() : config.API_BASE_URL
}

// 只回退已知的只读图片地址，保留签名的编码与顺序。原站图片无法再次进入此分支。
function originalMedia(src) {
  const base = config.DIRECT_API_BASE_URL
  if (typeof src !== 'string' || !base || !src.startsWith(base + '/api/v1/nutrition/media?')) return ''
  return config.API_BASE_URL + src.slice(base.length)
}

module.exports = {
  start, available, directReady, canWaitForList, current, succeeded, failed, domainRejected,
  prepareLogin, writeBase, mediaBase, originalMedia
}
