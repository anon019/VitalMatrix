const { itemName, snackFoods, snackKind } = require('../../utils/snack.js')

// 份量只取记录中的克重。蛋白质含量和补剂预设均不能用来反推份量。
function amount(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return ''
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? String(number) : ''
}

function snackItem(item) {
  const fullName = itemName(item)
  // 把产品名开头的英文品牌、规格另起一行，保留完整中文品名。
  const parts = fullName.match(/^([A-Za-z][\w .%+-]*) ([\u4e00-\u9fff].*)$/)
  return {
    name: parts ? parts[2] : fullName,
    brand: parts ? parts[1].trim() : '',
    kind: snackKind(fullName),
    grams: amount(item.estimated_weight ?? item.weight_g),
    note: item.notes || ''
  }
}

// 只拆分训练同步生成的整段备注。普通文字、合并记录和未知格式保留原样。
function trainingNote(notes, meal) {
  const match = notes.match(/^非?抗阻补剂[：:]\s*([^（；\n]+)（([^）；\n]+)）[，,]\s*练后([^；\n]+)$/)
  if (!match) return null
  const [, workout, context, intake] = match
  const [time, ...fields] = context.split(/[，,]\s*/)
  if (!/^\d{1,2}:\d{2}/.test(time)) return null
  const zones = fields.filter(field => !/^(record\s|detailed_sport_info=)/i.test(field))
  // 仅折叠和卡片营养合计相同的重复数字。不同数值、手写说明仍可直接看到。
  const summary = intake.replace(/约(\d+(?:\.\d+)?)g蛋白\/(\d+(?:\.\d+)?)kcal/i,
    (text, protein, kcal) => amount(meal.total_protein) === protein && amount(meal.total_calories) === kcal ? '' : text)
  return {
    workout: workout.replace(/\s*约(\d+)[′']/g, ' · 约 $1 分钟'),
    time: time.replace(/\s*UTC\+8$/, ''),
    zones: zones.join('，').replace(/\//g, ' · '),
    intake: (summary || intake).replace(/\s*\+\s*/g, ' + ').replace(/(乳清|肌酸)(\d)/g, '$1 $2')
      .replace(/(\d)(g|kcal|勺)/gi, '$1 $2')
  }
}

function buildSnackDetail(meal, localPhoto) {
  const analysis = meal.ai_analysis || meal.analysis || {}
  const items = snackFoods(meal).filter(itemName).map(snackItem)
  const estimated = analysis._source !== 'manual_supplement' && Boolean(
    localPhoto || meal.photo_path || meal.thumbnail_path || meal.ai_model || analysis._source === 'photo'
    || analysis.nutrition_analysis || analysis.analysis_quality || meal.nutrition_analysis || meal.analysis_quality
  )
  const totals = [
    ['calories', '热量', '千卡'], ['protein', '蛋白质', 'g'],
    ['carbs', '碳水', 'g'], ['fat', '脂肪', 'g']
  ].map(([key, label, unit]) => ({ label, unit, value: amount(meal['total_' + key]) }))
    // 保留明确记录的 0 千卡，不为肌酸铺开三项全零的营养素。
    .filter(metric => metric.value && (metric.unit !== 'g' || metric.value !== '0'))

  const notes = typeof meal.notes === 'string' && meal.notes.trim() ? meal.notes : ''
  const training = notes && trainingNote(notes, meal)
  return { items, totals, estimated, notes, ...(training ? { training } : {}) }
}

module.exports = { buildSnackDetail }
