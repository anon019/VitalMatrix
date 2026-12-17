const { getJournalRecords, saveJournal, getPendingJournal, createDaysObserver } = require('../../utils/research.js')
const { getResearchClock, shiftResearchDay, parseSafeDate } = require('../../utils/date.js')
const { TYPES, METHODS, buildJournal, journalView } = require('../journal.js')
const { updateView } = require('../../utils/view-state.js')

Page({
  data: {
    formVersion: 0,
    types: TYPES, typeIndex: 0, type: TYPES[0], methodNames: ['实测', '本人记录', '估算', '化验'], methodIndex: 0,
    day: '', time: '', maxDay: '', value: '', secondaryValue: '', label: '', tags: '', severity: '', dose: '', doseUnit: '', notes: '',
    supersedesId: '', source: 'manual', saving: false, saveMessage: '', saveError: '',
    records: [], listError: '', loading: true, nextOffset: null, start: '', end: '',
    researchMessage: '', conflict: false
  },
  onLoad() {
    this._isActive = true
    const clock = getResearchClock()
    this.setData({ day: clock.day, time: clock.time, maxDay: clock.day, start: shiftResearchDay(clock.day, -29), end: clock.day })
    this._records = new Map()
    this._observer = createDaysObserver({
      range: () => ({ start: this._savedDay || this.data.day, end: this._savedDay || this.data.day }),
      onUpdate: (days, { waiting, expired }) => updateView(this, { researchMessage: waiting ? (expired ? '数据仍在整理，可稍后手动刷新' : '数据整理中') : days.length ? '每日数据已整理' : '尚无每日整理结果' }),
      onError: () => this.setData({ researchMessage: '记录已保存，每日整理状态暂无法读取' })
    })
    const pending = getPendingJournal('health')
    if (pending) {
      this.restoreDraft(pending)
      this.setData({ saveMessage: '上次保存结果尚未确认。相同内容再次保存会复用原操作，不重复创建。' })
    }
  },
  onShow() {
    this._visible = true
    const day = getResearchClock().day
    const dates = !this._customRange && day !== this.data.maxDay
      ? { start: shiftResearchDay(day, -29), end: day } : {}
    updateView(this, { ...dates, maxDay: day, saving: Boolean(this._saving) })
    const needsRefresh = typeof wx.getStorageSync === 'function' && wx.getStorageSync('journalNeedsRefresh')
    if (needsRefresh && typeof wx.removeStorageSync === 'function') wx.removeStorageSync('journalNeedsRefresh')
    const hasPaged = this.data.records.length > 50 && !Object.keys(dates).length && !needsRefresh
    if (!hasPaged) {
      this.loadRecords(true)
    }
    if (this._savedDay) this._observer.start()
  },
  onHide() { this._visible = false; this._observer.stop(); this._listVersion = (this._listVersion || 0) + 1 },
  onUnload() { this._isActive = false; this.onHide() },
  clearSaveNotice() {
    if (this.data.conflict) return
    updateView(this, { saveMessage: '', saveError: '' })
  },
  input(event) {
    const field = event.currentTarget.dataset.field
    if (!['value', 'secondaryValue', 'label', 'tags', 'severity', 'dose', 'doseUnit', 'notes'].includes(field) || this.data.saving) return
    // 输入由原生控件显示，保存时再合并所有字段。
    if (!this._draft) this._draft = {}
    this._draft[field] = event.detail.value
  },
  selectType(event) {
    if (this.data.saving || this.data.supersedesId) return
    const index = Number(event.detail.value)
    const type = TYPES[index]
    if (!type) return
    const notes = this._draft?.notes ?? this.data.notes
    this._draft = null
    this.setData({ formVersion: this.data.formVersion + 1, notes, typeIndex: index, type, methodIndex: METHODS.indexOf(type.method || 'self_reported'), value: '', secondaryValue: '', label: '', tags: '', severity: '', dose: '', doseUnit: '', saveError: '', saveMessage: '' })
  },
  selectMethod(event) { if (!this.data.saving) this.setData({ methodIndex: Number(event.detail.value) }) },
  selectDay(event) { if (!this.data.saving) this.setData({ day: event.detail.value, saveMessage: '' }) },
  selectTime(event) { if (!this.data.saving) this.setData({ time: event.detail.value, saveMessage: '' }) },
  selectStart(event) { return this.selectRange('start', event.detail.value) },
  selectEnd(event) { return this.selectRange('end', event.detail.value) },
  selectRange(field, value) {
    if (this.data[field] === value) return
    this._customRange = true
    this.setData({ [field]: value })
    return this.loadRecords()
  },
  async loadRecords(reset = true, force = false) {
    if (!this._visible) return
    if (!reset && (this.data.loading || this.data.nextOffset == null)) return
    const { start, end } = this.data
    const version = this._listVersion = (this._listVersion || 0) + 1
    const range = start + '/' + end
    if (this._range !== range) {
      this._range = range
      this._records.clear()
      this._firstPage = null
      updateView(this, { records: [], nextOffset: null, listError: '' })
    }
    const span = (new Date(`${end}T00:00:00+08:00`) - new Date(`${start}T00:00:00+08:00`)) / 86400000
    if (!Number.isFinite(span) || span < 0 || span >= 366) {
      this.setData({ loading: false, listError: '请选择首尾不超过 366 天的有效日期范围' }); return
    }
    const offset = reset ? 0 : this.data.nextOffset
    if (force || !reset || !this._firstPage) updateView(this, { loading: true })
    try {
      const result = await getJournalRecords(start, end, offset, { recent: true, force })
      if (!this._visible || version !== this._listVersion) return
      if (!Array.isArray(result?.records)) throw new Error('健康记录格式暂不兼容')
      const next = result.next_offset
      if (next != null && (!Number.isInteger(next) || next <= offset)) throw new Error('分页状态异常，请刷新记录')
      if (reset && result === this._firstPage) {
        updateView(this, { loading: false, listError: '' })
        return
      }
      const incoming = new Map(result.records.map(record => [record.id, record]))
      const append = !reset && ![...incoming.keys()].some(id => this._records.has(id))
      const patch = { nextOffset: next ?? null, listError: '', loading: false }
      if (append) {
        let index = this.data.records.length
        for (const record of incoming.values()) patch[`records[${index++}]`] = journalView(record)
        for (const [id, record] of incoming) this._records.set(id, record)
        this.setData(patch)
      } else {
        const records = reset ? incoming : new Map([...this._records, ...incoming])
        patch.records = [...records.values()].map(journalView)
        this._records = records
        if (reset) this._firstPage = result
        updateView(this, patch)
      }
    } catch (error) {
      if (this._visible && version === this._listVersion) this.setData({ loading: false, listError: error.message || '健康记录加载失败' })
    }
  },
  loadMore() { return this.loadRecords(false) },
  refreshRecords() { return this.loadRecords(true, true) },
  onPullDownRefresh() { return this.refreshRecords().finally(() => wx.stopPullDownRefresh()) },
  restoreDraft(payload) {
    const view = journalView({ id: payload.supersedes_id, data: payload })
    if (!view.editable) return false
    this._draft = null
    const type = TYPES[view.typeIndex]
    const clock = getResearchClock(parseSafeDate(payload.occurred_at) || new Date())
    const measurements = payload.measurements || []
    const first = type.key === 'blood_pressure' ? measurements.find(item => item.code === 'blood_pressure_systolic') : measurements[0]
    const second = measurements.find(item => item.code === 'blood_pressure_diastolic')
    this.setData({
      formVersion: this.data.formVersion + 1,
      typeIndex: view.typeIndex, type, day: clock.day, time: clock.time,
      methodIndex: METHODS.indexOf(first?.method || type.method || 'self_reported'),
      value: first?.value == null ? '' : String(first.value), secondaryValue: second?.value == null ? '' : String(second.value),
      label: payload.label || '', tags: (payload.tags || []).join('，'),
      severity: payload.severity == null ? '' : String(payload.severity), dose: payload.dose == null ? '' : String(payload.dose), doseUnit: payload.dose_unit || '',
      notes: payload.notes || '', supersedesId: payload.supersedes_id || '', source: payload.source || 'manual', conflict: false, saveMessage: '', saveError: ''
    })
    return true
  },
  editRecord(event) {
    if (this.data.saving) return
    const record = this._records.get(event.currentTarget.dataset.id)
    if (!record || !journalView(record).editable) return
    this.restoreDraft({ ...record.data, supersedes_id: record.id })
    wx.pageScrollTo({ scrollTop: 0, duration: 200 })
  },
  newRecord() {
    if (this.data.saving) return
    this._draft = null
    const clock = getResearchClock()
    this.setData({ formVersion: this.data.formVersion + 1, supersedesId: '', source: 'manual', conflict: false, day: clock.day, time: clock.time, value: '', secondaryValue: '', label: '', tags: '', severity: '', dose: '', doseUnit: '', notes: '', saveMessage: '', saveError: '' })
  },
  async save() {
    if (this._saving || this.data.conflict) return
    let payload
    try {
      payload = buildJournal({ ...this.data, ...this._draft })
    } catch (error) {
      this.setData({ saveError: error.message })
      return
    }
    this._saving = true
    this.setData({ saving: true, saveError: '', saveMessage: '' })
    try {
      const result = await saveJournal('health', payload)
      this._savedDay = result.day || this.data.day
      if (!this._isActive) return
      // 成功即清空事实表单，研究整理未完成也不再提交已保存内容。
      this.newRecordAfterSave(result.research_status === 'queued' ? '已保存，数据整理中' : '已保存')
      if (this._visible) { this.refreshRecords(); this._observer.start(true) }
    } catch (error) {
      if (!this._isActive) return
      if (error.code === 409) {
        this.setData({ conflict: true, saveError: '记录版本或重试内容已变化。请刷新列表，选择最新记录重新修正。' })
        this.refreshRecords()
      } else this.setData({ saveError: error.code === 'TIMEOUT' || error.code === -1 ? '保存结果尚未确认，请保持内容不变并重试。' : error.message || '保存失败，请重试' })
    } finally { this._saving = false; if (this._isActive) this.setData({ saving: false }) }
  },
  newRecordAfterSave(saveMessage) {
    this._draft = null
    this.setData({ formVersion: this.data.formVersion + 1, saveMessage, supersedesId: '', source: 'manual', value: '', secondaryValue: '', label: '', tags: '', severity: '', dose: '', doseUnit: '', notes: '', conflict: false })
  },
  refreshResearch() { return this._observer.start(true) }
})
