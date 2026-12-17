// 历史详情可能把同一组食物放在多个字段里，只取第一组有效明细。
function itemName(item) {
  const name = item?.food_name || item?.name
  return typeof name === 'string' ? name.trim() : ''
}

function snackFoods(meal) {
  return [meal.food_items, meal.ai_analysis?.identified_foods, meal.analysis?.identified_foods, meal.identified_foods]
    .find(items => Array.isArray(items) && items.some(itemName)) || []
}

function snackKind(name) {
  if (/肌酸|\bcreatine\b/i.test(name)) return 'scoop'
  if (/乳清|蛋白粉|\bwhey\b|protein powder/i.test(name)) return 'shaker'
  return 'food'
}

function thumbnailKind(meal) {
  if (meal.thumbnail_path || meal.thumbnail_preview || meal.photo_path ||
      (meal.analysis_status && meal.analysis_status !== 'completed')) return ''

  const foods = snackFoods(meal)
  if (foods.length) {
    const kinds = foods.map(food => snackKind(itemName(food)))
    if (kinds.includes('food')) return ''
    return kinds.includes('shaker') && kinds.includes('scoop') ? 'pair' : kinds[0]
  }

  const analysis = meal.ai_analysis || meal.analysis
  if (analysis?._source === 'manual_supplement') {
    if (analysis.preset === 'resistance') return 'pair'
    if (analysis.preset === 'non_resistance') return 'scoop'
  }
  // 旧 compact 卡片不含品名和 preset。只匹配后端两种完整的无图补剂预设，
  // 不用四舍五入后的展示值，不从热量单项猜测，不据此生成详情或份量。
  if (analysis || meal.ai_model || meal.nutrition_analysis || meal.overall_rating ||
      meal.overall_score != null || meal.analysis_status !== 'completed' ||
      meal.total_carbs !== 0 || meal.total_fat !== 0) return ''
  if (meal.total_calories === 110 && meal.total_protein === 27) return 'pair'
  if (meal.total_calories === 0 && meal.total_protein === 0) return 'scoop'
  return ''
}

const titles = { pair: '乳清 + 肌酸', shaker: '乳清蛋白', scoop: '一水肌酸' }

function snackThumbnail(meal) {
  const snackIcon = thumbnailKind(meal)
  return snackIcon ? { snackIcon, snackTitle: titles[snackIcon] } : null
}

module.exports = { itemName, snackFoods, snackKind, snackThumbnail }
