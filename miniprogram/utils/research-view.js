const { formatLocalDateTime, parseSafeDate } = require('./date.js')
const DATASET_NAMES = {
  sleep: '睡眠记录', sleep_scores: '睡眠评分', readiness: '准备度', activity: '日常活动',
  stress: '压力', spo2: '血氧', cardiovascular_age: '心血管年龄', resilience: '恢复力',
  vo2_max: '最大摄氧量', sleep_time: '睡眠时间', oura_workouts: 'Oura 运动', tags: '设备标签',
  rest_mode: '休息模式', heart_rate: '心率采样', polar_exercises: 'Polar 训练',
  polar_sleep: 'Polar 睡眠', polar_recharge: '夜间恢复', meals: '餐食记录',
  journal: '健康记录', provider_records: '补充设备记录', sessions: '冥想与休息',
  ai_recommendations: '每日 AI 建议', health_reports: '健康报告', training_daily: '训练日汇总',
  training_weekly: '训练周汇总', nutrition_daily: '营养日汇总', daily_features: '每日研究指标'
}
const SOURCE_NAMES = {
  manual: '手动记录', nutrition: '饮食识别', oura: 'Oura', polar: 'Polar', ai: 'AI 建议',
  health_service: '健康分析', training_service: '训练汇总', nutrition_service: '营养汇总', research_service: '每日整理'
}
const METRIC_NAMES = {
  weight: '体重', blood_pressure_systolic: '收缩压', blood_pressure_diastolic: '舒张压',
  water: '饮水', caffeine: '咖啡因', fatigue: '疲劳', steps: '步数', average_hrv: '平均 HRV',
  calories: '热量', protein_g: '蛋白质', carbs_g: '碳水化合物', fat_g: '脂肪',
  total_sleep_minutes: '总睡眠时长', lowest_heart_rate: '最低心率'
}
function datasetName(name) {
  return DATASET_NAMES[name] || (/[\u4e00-\u9fff]/.test(name || '') ? name : '其他健康数据')
}
function valueText(value) {
  return value == null ? '暂无记录' : String(value)
}
function friendlyName(key, value) {
  const label = value?.label || value?.name || value?.description
  return label && /[\u4e00-\u9fff]/.test(label) ? label : (DATASET_NAMES[key] || METRIC_NAMES[key.split('.').pop()] || '扩展健康指标')
}
function deviceTime(value) {
  if (!value) return ''
  const date = parseSafeDate(value)
  return date ? formatLocalDateTime(date).slice(0, 16) : ''
}
function connectionView(key, connection) {
  const item = connection || {}
  const connected = typeof item.connected === 'boolean' ? item.connected : item.active
  const entries = Array.isArray(item.capabilities)
    ? item.capabilities.map((value, i) => [value.name || value.endpoint || String(i), value])
    : Object.entries(item.capabilities || {})
  return {
    key, name: key === 'oura' ? 'Oura' : 'Polar',
    status: connected === true ? '授权记录已启用' : connected === false ? '需要连接' : '连接状态未知',
    lastSync: deviceTime(item.last_sync_time ?? item.last_sync_at ?? item.last_sync) || '暂无记录',
    capabilities: entries.map(([code, capability]) => ({
      key: code, name: friendlyName(code, capability),
      status: capability?.available === false ? '此数据暂不可获取'
        : capability?.available === true ? '可获取' : '尚未确认'
    }))
  }
}
function catalogView(catalog) {
  if (!Array.isArray(catalog?.datasets)) throw new Error('数据目录格式暂不兼容，请稍后刷新')
  const metricEntries = Array.isArray(catalog.metrics)
    ? catalog.metrics.map((item, i) => [item.key || item.code || item.name || String(i), item])
    : Object.entries(catalog.metrics || {})
  return {
    datasets: catalog.datasets.map(item => ({
      key: item.name, name: datasetName(item.name), source: SOURCE_NAMES[item.source] || item.source || '来源待确认',
      description: item.description || '', records: valueText(item.records),
      recordedDays: valueText(item.recorded_days), firstDay: valueText(item.first_day), lastDay: valueText(item.last_day)
    })),
    connections: ['oura', 'polar'].map(key => connectionView(key, catalog.connections?.[key])),
    dirtyDays: valueText(catalog.materialization?.dirty_days),
    metrics: metricEntries.map(([key, item]) => ({ key, name: friendlyName(key, item), unit: ({ score_0_10: '分（0–10）', score: '分', steps: '步', minutes: '分钟', minute: '分钟', count: '次', bpm: '次/分钟' })[item.unit] || item.unit || '未标注单位' }))
  }
}
function dayView(day) {
  const quality = day.quality || {}
  const nutrition = quality.nutrition || {}
  return {
    day: day.day || day.date || '',
    status: day.materialized === false ? '尚未整理' : day.stale === true ? '整理中' : '已整理',
    partial: quality.partial_day === true,
    confirmed: day.materialized !== false && day.stale !== true && nutrition.complete_day_confirmed === true && nutrition.confirmation_outdated !== true,
    outdated: nutrition.confirmation_outdated === true,
    missing: (quality.missing_datasets || []).map(datasetName).join('、'),
    warnings: (quality.warnings || []).map(item => typeof item === 'string' ? item : item.message || item.description || '有数据质量提醒')
  }
}
module.exports = { datasetName, valueText, deviceTime, catalogView, dayView, METRIC_NAMES }
