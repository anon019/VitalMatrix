const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

global.wx = {
  getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
  setStorageSync() {},
  showToast() {}
}

async function settings(profile) {
  const api = require('../utils/request.js')
  const writes = []
  api.getUserInfo = async () => profile
  api.getPolarAuthStatus = async () => ({})
  api.clearCache = () => {}
  api.updateUserInfo = async body => writes.push(body)
  let definition
  global.Page = value => { definition = value }
  const id = require.resolve('../pages/settings/settings.js')
  delete require.cache[id]
  require(id)
  const page = {
    ...definition, _isActive: true,
    setData(update) { Object.assign(this.data, update) }
  }
  await page.loadData()
  return { page, writes }
}

const text = row => row.parts.map(part => part.text).join('')

test('goal rows split on enclosing punctuation without changing decimals, time, ranges or parenthetical notes', async () => {
  const { page } = await settings({
    health_goal: '本月记录：1.5-2.0；07:30 出发（A；B（C。D））；1:2 比例。\n晚间复盘',
    training_plan: '周二 (A; B)。周末。'
  })
  const [goal, plan] = page.data.goalSections
  assert.deepEqual(goal.rows.map(text), ['本月记录：1.5-2.0；', '07:30 出发（A；B（C。D））；', '1:2 比例。', '晚间复盘'])
  assert.equal(goal.rows[0].parts[0].strong, true)
  assert.equal(goal.rows[1].parts[0].strong, false)
  assert.equal(goal.rows[2].parts[0].strong, false)
  assert.deepEqual(plan.rows.map(text), ['周二 (A; B)。', '周末。'])
})

test('headings, lists and inline emphasis are display-only, with no truncation when editing or saving', async () => {
  const profile = {
    health_goal: '## 近期目标\n- **重点** 保留换行\n1. ' + '甲'.repeat(160),
    training_plan: '说明（' + '乙'.repeat(300) + '）。'
  }
  const { page, writes } = await settings(profile)
  const rows = page.data.goalSections[0].rows
  assert.equal(rows[0].heading, true)
  assert.equal(rows[1].bullet, true)
  assert.equal(rows[1].parts[0].strong, true)
  assert.equal(text(rows[1]), '重点 保留换行')
  assert.equal(rows[2].bullet, false)
  page.startGoalEdit()
  page.onGoalInput({ detail: { value: '临时内容' } })
  page.cancelGoalEdit()
  page.startGoalEdit()
  assert.equal(page.data.goalDraft, profile.health_goal)
  assert.equal(page.data.planDraft, profile.training_plan)
  const edited = profile.training_plan + '\n补充。'
  page.onPlanInput({ detail: { value: edited } })
  await page.saveGoalSettings()
  assert.deepEqual(writes, [{ ...profile, training_plan: edited }])
  assert.equal(text(page.data.goalSections[1].rows[1]), '补充。')
  assert.equal(page.data.editingGoal, false)
  const wxml = fs.readFileSync(path.join(__dirname, '../pages/settings/settings.wxml'), 'utf8')
  assert.match(wxml, /value="{{goalDraft}}"[^>]+maxlength="500"/)
  assert.match(wxml, /value="{{planDraft}}"[^>]+maxlength="1000"/)
})

test('empty fields never display a hard-coded personal plan', async () => {
  const { page, writes } = await settings({})
  assert.deepEqual(page.data.goalSections.map(section => section.rows), [[], []])
  page.startGoalEdit()
  assert.equal(page.data.goalDraft, '')
  assert.equal(page.data.planDraft, '')
  await page.saveGoalSettings()
  assert.equal(writes.length, 0)
})
