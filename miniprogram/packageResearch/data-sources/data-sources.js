const { getResearchCatalog, getOuraStatus, getOuraAuthUrl, syncOura, getResearchDays, openResearch } = require('../../utils/research.js')
const { updateView } = require('../../utils/view-state.js')
const { catalogView } = require('../../utils/research-view.js')
const { getResearchClock } = require('../../utils/date.js')
const { clearCache } = require('../../utils/request.js')

Page({
  data: { connections: [], loading: false, catalogError: '', statusError: '', ouraStatus: '正在检查连接…', connected: null, checking: false, authorizing: false, syncing: false, syncMessage: '' },
  onLoad() { this._visible = false },
  onShow() {
    this._visible = true
    updateView(this, {
      syncing: !!this._syncing, authorizing: !!this._authorizing,
      syncMessage: this._syncMessage || this.data.syncMessage
    })
    return this.refresh(!!this._awaitingAuth)
  },
  onHide() {
    this._visible = false
    // 目录可能在后台先完成。回到前台重新接收目录，仍共用正在进行的连接检查。
    this._refreshPromise = null
  },
  onUnload() { this.onHide() },
  onPullDownRefresh() { return this.refresh().finally(() => wx.stopPullDownRefresh()) },
  async refresh(force = true) {
    const isForce = typeof force === 'boolean' ? force : true
    if (this._refreshPromise) return this._refreshPromise
    const promise = Promise.allSettled([this.loadCatalog(isForce), this.checkConnection()])
      .finally(() => { if (this._refreshPromise === promise) this._refreshPromise = null })
    this._refreshPromise = promise
    return promise
  },
  async loadCatalog(force = false) {
    const revision = this._catalogRevision = (this._catalogRevision || 0) + 1
    if (this._visible && !this.data.connections.length) updateView(this, { loading: true })
    try {
      const result = catalogView(await getResearchCatalog('sources', force))
      if (this._visible && revision === this._catalogRevision) {
        updateView(this, { connections: result.connections, catalogError: '', loading: false })
      }
      return true
    } catch (error) {
      if (this._visible && revision === this._catalogRevision) {
        updateView(this, { catalogError: error.message || '数据来源暂时无法加载', loading: false })
      }
      return false
    }
  },
  async checkConnection() {
    if (this._checkPromise) return this._checkPromise
    updateView(this, { checking: true, ouraStatus: '正在检查连接…', statusError: '' })
    const promise = getOuraStatus().then(status => {
      if (status?.connected === false && /^检查失败/.test(status.message || '')) {
        throw new Error('暂时无法检查 Oura 连接，请稍后重试')
      }
      if (typeof status?.connected !== 'boolean') throw new Error('连接状态格式暂不兼容')
      if (this._visible) {
        this._awaitingAuth = false
        updateView(this, { checking: false, connected: status.connected, ouraStatus: status.connected ? '连接正常（已实时检查）' : '需要连接或重新授权', statusError: '' })
      }
      return true
    }).catch(error => {
      if (this._visible) updateView(this, { checking: false, connected: null, statusError: error.message || '暂时无法检查连接', ouraStatus: '连接状态待检查' })
      return false
    }).finally(() => { this._checkPromise = null })
    this._checkPromise = promise
    return promise
  },
  async copyAuthLink() {
    if (this._authorizing) return
    this._authorizing = true
    this.setData({ authorizing: true })
    try {
      const { auth_url: url } = await getOuraAuthUrl()
      if (typeof url !== 'string' || !/^https:\/\//i.test(url)) throw new Error('暂时无法获取授权链接')
      if (!this._visible) return
      await new Promise((resolve, reject) => wx.setClipboardData({ data: url, success: resolve, fail: reject }))
      this._awaitingAuth = true
      wx.showModal({ title: '授权链接已复制', content: '请在手机浏览器中打开链接并完成 Oura 授权，再返回此页检查连接。复制链接不代表授权完成。', showCancel: false })
    } catch (error) {
      if (this._visible) wx.showToast({ title: error.message || '复制失败，请重试', icon: 'none' })
    } finally { this._authorizing = false; if (this._visible) this.setData({ authorizing: false }) }
  },
  syncRecent() { return this.performSync(7) },
  syncMonth() { return this.performSync(30) },
  async performSync(days) {
    if (this._syncing) return
    this._syncing = true
    this._syncMessage = '正在同步，请稍候…'
    this.setData({ syncing: true, syncMessage: this._syncMessage })
    try {
      await syncOura(days)
      clearCache('/api/v1/oura')
      this._syncMessage = '同步已完成，数据正在按后台计划整理。'
      if (!this._visible) return
      // 不将 stats 各项处理数量累计为“新增”；同步后仅刷新目录和当天整理状态。
      const day = getResearchClock().day
      const results = await Promise.allSettled([this.loadCatalog(true), getResearchDays(day, day, { qualityOnly: true, force: true }), this.checkConnection()])
      if (results.some(item => item.status === 'rejected' || item.value === false)) {
        this._syncMessage = '同步已完成，部分整理状态未能刷新，可稍后重试。'
      }
    } catch (error) {
      this._syncMessage = error.code === 'TIMEOUT' ? '同步响应超时，服务器可能仍在处理。请稍后检查数据，避免立即重复同步。' : error.message || '同步失败，请稍后重试'
    } finally {
      this._syncing = false
      if (this._visible) this.setData({ syncing: false, syncMessage: this._syncMessage })
    }
  },
  openQuality() { openResearch('data-quality') }
})
