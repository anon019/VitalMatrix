const images = require('./meal-images.js')
const { getMeals } = require('./request.js')
const { REQUEST_TIMEOUT } = require('./config.js')
const { formatLocalDate } = require('./date.js')
const RETRYABLE = new Set(['TIMEOUT', -1, 502, 504, 520, 522, 524, 525, 526])

const FIRST_ATTEMPT_MS = 4000

function measure(timing) {
  // 仅留毫秒数和节点代码，不保留响应头、请求标识或用户信息。
  return (headers, profile) => {
    if (profile) {
      const phases = []
      const add = (label, a, b) => {
        if (Number.isFinite(a) && a > 0 && Number.isFinite(b) && b >= a) {
          phases.push(`${label} ${Math.round(b - a)}`)
        }
      }
      add('DNS', profile.domainLookupStart, profile.domainLookupEnd)
      add('建连', profile.connectStart, profile.connectEnd)
      add('等首包', profile.requestStart, profile.responseStart)
      add('接收', profile.responseStart, profile.responseEnd)
      if (phases.length) timing.phases = phases.join(' · ')
    }
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === 'server-timing') {
        timing.app = String(headers[name]).match(/\bapp;dur=([\d.]+)/)?.[1]
      } else if (name.toLowerCase() === 'cf-ray') {
        timing.edge = String(headers[name]).match(/-([A-Z]{3})$/)?.[1]
      } else if (name.toLowerCase() === 'x-health-route' && headers[name] === 'direct') {
        timing.direct = true
      }
    }
  }
}

function firstPage(size, withPhotos, timeout = FIRST_ATTEMPT_MS, backup = false) {
  const start = Date.now()
  const timing = { withPhotos, backup }
  const params = { page: 1, page_size: size, compact: true, quick_view: true, card_images: withPhotos }
  if (size === 10) params.summary_date = formatLocalDate()
  // 保留原有分页，只内嵌首屏的三张图，后续卡片按需加载签名缩略图。
  if (withPhotos) Object.assign(params, { preview_limit: 3, fast_view: true })
  return getMeals(params, {
    pairedRead: true, onTimingHeaders: measure(timing), timeout, alternateRead: backup
  }).then(result => {
    if (!Array.isArray(result?.meals)) throw new Error('餐食列表返回异常')
    timing.elapsed = Date.now() - start
    return { ...result, timing }
  })
}

// 缺字段需要补读。只有服务器明确返回同日的 null 才表示今天确实没有记录。
function cardSummary(result, today) {
  if (result?.summary_date !== today) return null
  const value = result.summary
  if (value !== null && !(Number.isInteger(value?.meals_count) && value.meals_count > 0)) return null
  return { value }
}

function primeRecentMeals(loginAt) {
  if (wx.getStorageSync('nutritionNeedsRefresh')) return
  images.prime(loginAt, () => firstPage(10, true))
}

// 首页已发出的请求也算一次。慢连接上不并发抢带宽，失败后只用剩余预算重试一次。
async function listRequest({ warm, size, previews, canRetry }) {
  const start = Date.now()
  try {
    if (!warm) return await firstPage(size, !previews)
    const result = await warm.pending
    if (result) return result
    throw { code: warm.errorCode || 'INVALID' }
  } catch (error) {
    const remaining = REQUEST_TIMEOUT - Math.max(0, Date.now() - start)
    if (!RETRYABLE.has(error?.code) || remaining < 1000 || !canRetry()) throw error
    return firstPage(size, !previews, remaining, true)
  }
}

// 汇总和列表任一成功都可交付同一页。先失败或旧服务没有附图时，仍等另一路。
async function recentMeals(options) {
  const list = listRequest(options)
  if (!options.overview) return list
  const first = await Promise.race([
    list.catch(error => {
      if (!RETRYABLE.has(error?.code)) throw error
      return null
    }),
    options.overview
  ])
  return first || await options.overview || list
}

function timingSummary(read) {
  if (!read) return '还没有读取记录'
  const lines = []
  if (read.reused) lines.push('本次回访沿用已渲染的列表，以下为上次读取')
  if (read.visible != null) lines.push(`进入到首屏文字 ${read.visible} ms${read.snapshot ? '（快照）' : ''}`)
  if (read.prefetched) lines.push('首页已提前取回，切页后复用')
  if (read.early != null) lines.push(`汇总先显示文字 ${read.early} ms`)
  if (read.hasText) lines.push('刷新期间保留了上次的文字')
  if (read.error) lines.push(`本次${read.error === 'TIMEOUT' ? '超时' : '未成功'}，等待 ${read.elapsed} ms`)
  else if (read.draw != null) lines.push(`${read.early != null ? '图文列表更新' : '本次文字更新'} ${read.draw} ms`)
  else lines.push('正在更新文字')
  if (read.visibleThird != null) lines.push(`进入到前三图加载 ${read.visibleThird} ms（${read.restoredThird ? '本机快照' : '从读取起 ' + read.third + ' ms'}）`)
  else if (read.third != null) lines.push(`前三图加载 ${read.third} ms`)
  else if (read.photoFallback) lines.push('图文列表未返回，改用单图')
  else if (read.cached) lines.push('可复用内存中的图片')
  const timing = read.first
  if (timing) {
    const node = timing.direct ? ' · 香港直连' : timing.edge ? ` · ${timing.edge}` : ''
    const kind = timing.overview ? '汇总带图' : timing.backup ? '首屏补读' : timing.withPhotos ? '带图' : '文字'
    lines.push(`${kind}请求 ${timing.elapsed} ms${node}`)
    if (timing.phases) lines.push(`${timing.phases} ms`)
    if (timing.app) lines.push(`其中服务端 ${timing.app} ms`)
  }
  return lines.join('\n')
}

module.exports = { primeRecentMeals, recentMeals, timingSummary, measure, cardSummary }
