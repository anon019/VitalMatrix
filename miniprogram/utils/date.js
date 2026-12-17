function padNumber(value) {
  return String(value).padStart(2, '0')
}

function cloneDate(date) {
  return new Date(date.getTime())
}

function addDays(date, days) {
  const nextDate = cloneDate(date)
  nextDate.setDate(nextDate.getDate() + days)
  return nextDate
}

function formatLocalDate(date = new Date()) {
  const targetDate = date instanceof Date ? date : new Date(date)

  return `${targetDate.getFullYear()}-${padNumber(targetDate.getMonth() + 1)}-${padNumber(targetDate.getDate())}`
}

/**
 * 将时间格式化为营养上传接口要求的本地时间，不转换为 UTC。
 * 输出示例：2026-08-23 09:05
 */
function formatLocalDateTime(date = new Date()) {
  const targetDate = date instanceof Date ? date : new Date(date)

  return `${formatLocalDate(targetDate)} ${padNumber(targetDate.getHours())}:${padNumber(targetDate.getMinutes())}`
}

function getRecentLocalDates(days, endDate = new Date()) {
  const dates = []

  for (let i = days - 1; i >= 0; i--) {
    dates.push(formatLocalDate(addDays(endDate, -i)))
  }

  return dates
}

function getMonday(date = new Date()) {
  const monday = cloneDate(date)
  const day = monday.getDay()
  const diff = day === 0 ? -6 : 1 - day

  monday.setDate(monday.getDate() + diff)
  return monday
}

// 研究数据集按 UTC+8 自然日归档，与设备当前时区无关。
function getResearchClock(now = new Date()) {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000)
  return {
    day: shifted.toISOString().slice(0, 10),
    time: shifted.toISOString().slice(11, 16)
  }
}

function researchOccurredAt(day, time, now = new Date()) {
  const value = `${day}T${time}:00+08:00`
  const parsed = new Date(value)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}$/.test(time) ||
      !Number.isFinite(parsed.getTime()) ||
      getResearchClock(parsed).day !== day || getResearchClock(parsed).time !== time) {
    throw new Error('请选择有效的日期和时间')
  }
  if (parsed.getTime() > now.getTime()) throw new Error('不能记录未来发生的事实，请调整时间')
  return value
}

/**
 * 兼容 iOS WebKit 的安全日期解析：
 * - 纯日期 YYYY-MM-DD 按本地自然日解析，避免被当成 UTC 00:00 导致星期偏移
 * - YYYY-MM-DD HH:mm(:ss) 自动转换斜杠格式，避免 iOS new Date() 返回 Invalid Date
 */
function parseSafeDate(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : new Date(value.getTime())
  if (typeof value === 'number') {
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? null : d
  }
  if (!value || typeof value !== 'string') return null

  const trimmed = value.trim()
  if (!trimmed) return null
  const pureDateMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (pureDateMatch) {
    return new Date(Number(pureDateMatch[1]), Number(pureDateMatch[2]) - 1, Number(pureDateMatch[3]))
  }

  // 带时区或 ISO T 格式先尝试原生解析
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(trimmed)) {
    const parsed = new Date(trimmed)
    if (!Number.isNaN(parsed.getTime())) return parsed
  }

  // 空格分隔的无时区时间在 iOS 上会报 Invalid Date，替换为 /
  const normalized = trimmed.replace(/-/g, '/').replace('T', ' ')
  const fallback = new Date(normalized)
  if (!Number.isNaN(fallback.getTime())) return fallback

  const finalDate = new Date(trimmed)
  return Number.isNaN(finalDate.getTime()) ? null : finalDate
}

function shiftResearchDay(day, offset) {
  return getResearchClock(new Date(new Date(`${day}T00:00:00+08:00`).getTime() + offset * 86400000)).day
}

module.exports = {
  addDays,
  formatLocalDate,
  formatLocalDateTime,
  getRecentLocalDates,
  getMonday,
  getResearchClock,
  researchOccurredAt,
  shiftResearchDay,
  parseSafeDate
}
