const { test } = require('node:test')
const assert = require('node:assert/strict')
const { buildSnackDetail } = require('../pages/nutrition-detail/snack-detail.js')

let page
global.wx = { getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }) }
global.Page = value => { page = value }
require('../pages/nutrition/nutrition.js')
const list = page
require('../pages/nutrition-detail/nutrition-detail.js')
const detail = page

const compact = {
  id: 'one', meal_type: 'snack', analysis_status: 'completed', thumbnail_path: null,
  total_calories: 0, total_protein: 0, total_carbs: 0, total_fat: 0
}
const pair = { ...compact, total_calories: 110, total_protein: 27 }
const whey = { name: 'California Gold Nutrition Whey Protein Isolate' }
const creatine = { food_name: 'California Gold Nutrition 微粉化一水肌酸' }

test('compact supplement cards use local art without entering the photo cache or loading details', () => {
  const single = list.formatMealItem(compact)
  const both = list.formatMealItem(pair)
  assert.equal(single.snackIcon, 'scoop')
  assert.equal(single.snackTitle, '一水肌酸')
  assert.equal(both.snackIcon, 'pair')
  assert.equal(both.snackTitle, '乳清 + 肌酸')
  assert.equal(both.thumbnail_path, '')
  assert.deepEqual(buildSnackDetail(pair).items, [])
  assert.equal(list.formatMealItem({ ...compact, ai_analysis: {
    _source: 'manual_supplement', preset: 'resistance'
  } }).snackIcon, 'pair')
})

test('named items override presets and match the icons on the detail page', () => {
  for (const [foods, icon] of [[[whey], 'shaker'], [[creatine], 'scoop'], [[creatine, whey], 'pair']]) {
    const meal = { ...pair, food_items: foods, notes: 'private', ai_analysis: {
      _source: 'manual_supplement', preset: 'non_resistance', external_id: 'private'
    } }
    const card = list.formatMealItem(meal)
    assert.equal(card.snackIcon, icon)
    const icons = buildSnackDetail(meal).items.map(item => item.kind)
    assert.deepEqual(icons, icon === 'pair' ? ['scoop', 'shaker'] : [icon])
    assert.doesNotMatch(JSON.stringify(card), /private|food_items|California/)
  }
  assert.equal(list.formatMealItem({ ...compact, analysis: {
    identified_foods: [{ name: 'CGN 100% 分离乳清蛋白粉' }]
  } }).snackIcon, 'shaker')
})

test('ordinary snacks, photos, incomplete data and other meals keep their existing rendering path', () => {
  for (const patch of [
    { meal_type: 'lunch' }, { food_items: [{ name: '水' }] }, { food_items: [whey, { name: '香蕉' }] },
    { overall_score: 0 }, { overall_rating: '良好' }, { total_fat: null }, { total_protein: 0.01 },
    { total_calories: undefined }, { analysis_status: 'processing' }, { analysis_status: 'failed' },
    { photo_path: '/photo' }, { thumbnail_path: '/thumb' }, { thumbnail_preview: 'data:image/jpeg;base64,YQ==' },
    { ai_analysis: { _source: 'photo' } }
  ]) assert.equal(list.formatMealItem({ ...compact, ...patch }).snackIcon, undefined)
  assert.equal(list.formatMealItem(pair, null, 'wxfile://local').snackIcon, undefined)
})

test('training notes keep the source and collapse only matching nutrition totals', () => {
  const notes = '抗阻补剂：周三 Polar 力量训练约30′（12:30–13:00 UTC+8，record abc，detailed_sport_info=STRENGTH_TRAINING），练后乳清1勺约27g蛋白/110kcal+肌酸5g'
  const snack = buildSnackDetail({ ...pair, notes })
  assert.equal(snack.notes, notes)
  assert.deepEqual(snack.training, {
    workout: '周三 Polar 力量训练 · 约 30 分钟', time: '12:30–13:00', zones: '', intake: '乳清 1 勺 + 肌酸 5 g'
  })
  assert.match(buildSnackDetail({ ...compact, notes }).training.intake, /27 g蛋白\/110 kcal/)
  const patches = []
  const instance = { data: { meal: { snack } }, setData(patch) { patches.push(patch) } }
  detail.toggleSnackNote.call(instance)
  assert.deepEqual(patches, [{ 'meal.snack.training.expanded': true }])
})

test('zone details remain visible and unsupported or merged notes stay verbatim', () => {
  const notes = '非抗阻补剂：周四 Polar 跑步 Zone2 约45′（14:00–14:45 UTC+8，record abc，Z2 40′/Z4 30s），练后仅肌酸5g，无乳清'
  const single = buildSnackDetail({ ...compact, notes })
  assert.equal(single.training.zones, 'Z2 40′ · Z4 30s')
  assert.equal(single.training.intake, '仅肌酸 5 g，无乳清')
  for (const raw of ['手写备注：水 300ml\n  第二行', notes + '；' + notes, notes.replace('练后', '练前')]) {
    const snack = buildSnackDetail({ notes: raw })
    assert.equal(snack.notes, raw)
    assert.equal(snack.training, undefined)
  }
  assert.equal(buildSnackDetail({ notes: '   ' }).notes, '')
})
