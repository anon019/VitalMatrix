const { getResearchCatalog, createDaysObserver, openResearch } = require('../../utils/research.js')
const { updateView } = require('../../utils/view-state.js')
const { catalogView, dayView } = require('../../utils/research-view.js')
const { getResearchClock, shiftResearchDay } = require('../../utils/date.js')

Page({
  data: { datasets: [], selectedDataset: null, connections: [], metrics: [], metricCount: 0, dirtyDays: '待检查', days: [], start: '', end: '', loading: true, daysLoading: true, catalogError: '', daysError: '', waiting: false, expired: false, showMetrics: false },
  onLoad() {
    const end = getResearchClock().day
    this.setData({ start: shiftResearchDay(end, -6), end })
    this._observer = createDaysObserver({
      range: () => ({ start: this.data.start, end: this.data.end }),
      onUpdate: (days, state) => updateView(this, { days: days.map(dayView).reverse(), daysError: '', daysLoading: false, ...state }),
      onError: error => updateView(this, { daysError: error.message || '每日状态加载失败', daysLoading: false, waiting: false })
    })
  },
  onShow() {
    this._visible = true
    const end = getResearchClock().day
    if (end !== this.data.end) this.setData({ start: shiftResearchDay(end, -6), end, days: [], daysLoading: true })
    return this.refresh(false)
  },
  onHide() { this._visible = false; this._observer.stop() },
  onUnload() { this._visible = false; this._observer.stop() },
  async loadCatalog(force = true) {
    const isForce = typeof force === 'boolean' ? force : true
    if (this._catalogPromise) return this._catalogPromise
    if (isForce || !this.data.datasets.length) updateView(this, { loading: true })
    const promise = getResearchCatalog('quality', isForce).then(catalog => {
      if (!this._visible) return
      const { metrics, datasets, connections, dirtyDays } = catalogView(catalog)
      this._metrics = metrics
      this._datasetDetails = new Map(datasets.map(row => [row.key, row]))
      updateView(this, {
        datasets: datasets.map(({ key, name, records, recordedDays }) => ({ key, name, records, recordedDays })),
        selectedDataset: this._datasetDetails.get(this.data.selectedDataset?.key) || null,
        connections, dirtyDays, metricCount: metrics.length, metrics: this.data.showMetrics ? metrics : [],
        catalogError: '', loading: false
      })
    }).catch(error => {
      if (this._visible) updateView(this, { catalogError: error.message || '数据目录加载失败', loading: false })
    }).finally(() => { this._catalogPromise = null })
    this._catalogPromise = promise
    return promise
  },
  refresh(force = true) { return Promise.allSettled([this._observer.start(force), this.loadCatalog(force)]) },
  onPullDownRefresh() { return this.refresh().finally(() => wx.stopPullDownRefresh()) },
  refreshDays() {
    updateView(this, { daysLoading: true })
    return this._observer.start(true)
  },
  toggleDataset(event) {
    const key = event.currentTarget.dataset.key
    const row = this._datasetDetails?.get(key)
    if (row) updateView(this, { selectedDataset: this.data.selectedDataset?.key === key ? null : row })
  },
  toggleMetrics() {
    const showMetrics = !this.data.showMetrics
    updateView(this, { showMetrics, ...(showMetrics ? { metrics: this._metrics || [] } : {}) })
  },
  openSources() { openResearch('data-sources') },
  openJournal() { openResearch('health-journal') }
})
