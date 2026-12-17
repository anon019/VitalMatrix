const { updateView } = require('./view-state.js')
const { snapshotVersion } = require('./swr-cache.js')

// 标签页会被微信保留。登录变化时先清掉原会话的展示和草稿，再加载新数据。
function bindSession(page, loginAt) {
  const changed = Boolean(loginAt && page._viewLoginAt && page._viewLoginAt !== loginAt)
  if (loginAt) page._viewLoginAt = loginAt
  if (changed && page.resetSessionState) {
    page._loadPromise = null
    page._revision = (page._revision || 0) + 1
    page._hasLoadedOnce = false
    page._lastRefresh = 0
    page.resetSessionState()
    updateView(page, { ...page._initialView, loading: true, loadError: '', authError: '' })
  }
  return changed
}

function resumePage(page) {
  const session = getApp().globalData
  if (!page._isActive || !session?.isLoggedIn || page.data.authRetrying) return false
  const failed = page.data.authError
  const changed = bindSession(page, session.loginAt)
  if (!changed && !failed) return false
  updateView(page, { loading: true, authError: '' })
  return true
}

function needsRefresh(page) {
  return page._loadKey && page._loadVersion !== snapshotVersion(page._loadKey)
}

// 相同页面、周期、登录和版本共享读取。失效时允许新请求接管，旧请求无权刷新视图或快照。
function loadView(page, key, options = {}) {
  const version = snapshotVersion(key)
  if (page._loadPromise && page._loadKey === key && page._loadVersion === version &&
      !options.newRange && !options.completed && !(!options.silent && page._loadSilent)) return page._loadPromise
  page._loadKey = key
  page._loadVersion = version
  page._loadSilent = Boolean(options.silent)
  const revision = page._revision = (page._revision || 0) + 1
  const active = () => page._isActive && page._revision === revision
  const loginChanged = () => {
    const loginAt = typeof getApp === 'function' && getApp()?.globalData?.loginAt
    return Boolean(loginAt && page._viewLoginAt && loginAt !== page._viewLoginAt)
  }
  const current = () => active() && !needsRefresh(page) && !loginChanged()
  const promise = page.performLoadData({ ...options, current }).then(result => {
    // 只有仍可见的页面才补读一次，离开后由 onShow 负责。
    if (!active() || page._visible === false || page.data.authError) return result
    const changed = loginChanged()
    if (!changed && !needsRefresh(page)) return result
    if (changed && !resumePage(page)) return result
    if (!getApp().globalData?.isLoggedIn) return result
    if (!options.recovered) return page.loadData({ silent: true, recovered: true })
    // 补读期间再次失效时保留重试入口，避免无限请求或空白页一直转圈。
    updateView(page, {
      loading: false, loadError: '数据刚刚有变动，请重新加载',
      ...('healthLoading' in page.data ? { healthLoading: false } : {})
    })
    return false
  }).finally(() => {
    if (page._loadPromise === promise) page._loadPromise = null
  })
  page._loadPromise = promise
  return promise
}

function getAuthErrorMessage(error) {
  return error?.message || '数据连接失败，请稍后重试'
}

function showPageAuthFailure(page, error, extraState = {}) {
  if (!page || page._isActive === false) return
  updateView(page, {
    ...extraState,
    loading: false,
    authError: getAuthErrorMessage(error)
  })
}

function loadPageAfterAuthentication(page, loader, options = {}) {
  const { failureState = {} } = options
  const app = getApp()
  if (page.resetSessionState && !page._initialView) page._initialView = { ...page.data }

  return app.whenAuthenticated()
    .then(session => {
      if (page._isActive === false) return null
      bindSession(page, session?.loginAt)
      if (page.data.authError) page.setData({ authError: '' })
      return loader(session?.loginAt)
    })
    .catch(error => {
      showPageAuthFailure(page, error, failureState)
      return null
    })
}

function retryPageAuthentication(page, loader, options = {}) {
  const { loadingState = {}, failureState = {} } = options
  if (page._isActive === false) return Promise.resolve(null)
  if (page._authRetry) return page._authRetry
  // 认证完成前保留恢复面板，避免重试时闪现上次的健康数据。
  page.setData({ authRetrying: true })
  page._authRetry = getApp().retryAuthentication()
    .then(session => {
      if (page._isActive === false) return null
      bindSession(page, session?.loginAt)
      page.setData({ ...loadingState, loading: true, authError: '', authRetrying: false })
      return loader(session?.loginAt)
    })
    .catch(error => {
      showPageAuthFailure(page, error, { ...failureState, authRetrying: false })
      return null
    })
    .finally(() => { page._authRetry = null })
  return page._authRetry
}

module.exports = {
  resumePage, loadView, needsRefresh,
  showPageAuthFailure,
  loadPageAfterAuthentication,
  retryPageAuthentication
}
