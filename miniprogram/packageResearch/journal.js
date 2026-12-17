const { researchOccurredAt } = require('../utils/date.js')
const { METRIC_NAMES } = require('../utils/research-view.js')
const TYPES = [
  { key: 'weight', name: '体重', kind: 'measurement', unit: 'kg', method: 'measured' },
  { key: 'blood_pressure', name: '血压', kind: 'measurement', unit: 'mmHg', method: 'measured' },
  { key: 'water', name: '饮水', kind: 'measurement', unit: 'mL', method: 'self_reported' },
  { key: 'caffeine', name: '咖啡因', kind: 'measurement', unit: 'mg', method: 'estimated' },
  { key: 'fatigue', name: '疲劳', kind: 'measurement', unit: 'score_0_10', method: 'self_reported' },
  { key: 'symptom', name: '症状', kind: 'symptom' },
  { key: 'medication', name: '用药', kind: 'medication' },
  { key: 'supplement', name: '补剂', kind: 'supplement' },
  { key: 'lifestyle', name: '生活事件', kind: 'lifestyle' }
]
const METHODS = ['measured', 'self_reported', 'estimated', 'lab']
function number(value, label, max = Infinity) {
  if (String(value).trim() === '' || !Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > max) {
    throw new Error(`请填写有效的${label}${max === 10 ? '（0–10）' : ''}`)
  }
  return Number(value)
}
function buildJournal(draft, now = new Date()) {
  const type = TYPES[draft.typeIndex]
  if (!type) throw new Error('请选择记录类型')
  const payload = {
    source: draft.source || 'manual', kind: type.kind,
    occurred_at: researchOccurredAt(draft.day, draft.time, now)
  }
  if (draft.supersedesId) payload.supersedes_id = draft.supersedesId
  if (draft.notes?.trim()) payload.notes = draft.notes.trim()
  if (type.kind === 'measurement') {
    const method = METHODS[draft.methodIndex]
    if (!method) throw new Error('请选择记录方式')
    payload.measurements = type.key === 'blood_pressure'
      ? [
        { code: 'blood_pressure_systolic', value: number(draft.value, '收缩压'), unit: type.unit, method },
        { code: 'blood_pressure_diastolic', value: number(draft.secondaryValue, '舒张压'), unit: type.unit, method }
      ]
      : [{ code: type.key, value: number(draft.value, type.name, type.key === 'fatigue' ? 10 : Infinity), unit: type.unit, method }]
  } else {
    if (!draft.label?.trim()) throw new Error('请填写记录名称')
    payload.label = draft.label.trim()
    if (draft.tags?.trim()) payload.tags = draft.tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean)
    if (String(draft.severity ?? '').trim() !== '') payload.severity = number(draft.severity, '程度', 10)
    if (type.kind === 'medication' || type.kind === 'supplement') {
      const hasDose = String(draft.dose ?? '').trim() !== ''
      const hasUnit = Boolean(draft.doseUnit?.trim())
      if (hasDose !== hasUnit) throw new Error('剂量与剂量单位需要同时填写')
      if (hasDose) { payload.dose = number(draft.dose, '剂量'); payload.dose_unit = draft.doseUnit.trim() }
    }
  }
  return payload
}
function journalView(record) {
  const data = record.data || {}
  const measurements = data.measurements || []
  const key = data.kind === 'measurement'
    ? (measurements.some(item => item.code === 'blood_pressure_systolic') ? 'blood_pressure' : measurements[0]?.code)
    : data.kind
  const typeIndex = TYPES.findIndex(type => type.key === key)
  // 仅编辑可完整映射的记录，避免丢失未知测量、区间或混合剂量字段。
  const expectedCodes = key === 'blood_pressure' ? ['blood_pressure_systolic', 'blood_pressure_diastolic'] : [key]
  const editable = typeIndex >= 0 && !data.ended_at &&
    (data.kind !== 'measurement' || (measurements.length === expectedCodes.length &&
      expectedCodes.every(code => measurements.some(item => item.code === code && item.unit === TYPES[typeIndex].unit && METHODS.includes(item.method))) &&
      new Set(measurements.map(item => item.method)).size === 1))
  const summary = measurements.length
    ? measurements.map(item => `${METRIC_NAMES[item.code] || '测量'} ${item.value == null ? '未知' : item.value} ${item.unit === 'score_0_10' ? '分（0–10）' : item.unit || ''}`).join(' · ')
    : data.kind === 'nutrition_coverage' ? (data.complete ? '本人确认摄入记录完整' : '已撤销完整确认')
      : `${data.label || '健康事件'}${data.dose != null ? ` · ${data.dose} ${data.dose_unit || ''}` : ''}`
  return {
    id: record.id, typeIndex, editable,
    title: TYPES[typeIndex]?.name || (data.kind === 'nutrition_coverage' ? '饮食完整确认' : '健康记录'),
    time: data.occurred_at || record.occurred_at || '', summary,
    notes: data.notes || ''
  }
}
module.exports = { TYPES, METHODS, buildJournal, journalView }
