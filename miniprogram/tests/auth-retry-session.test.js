const { test, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { retryPageAuthentication } = require('../utils/page-auth.js')

function createPage(retryAuthentication) {
  global.getApp = () => ({ retryAuthentication })
  return {
    data: { loading: false, authError: '连接失败' },
    setData(patch) { Object.assign(this.data, patch) }
  }
}

afterEach(() => { delete global.getApp })

test('concurrent retries load once with only the recovered login timestamp', async () => {
  const page = createPage(async () => ({ loginAt: 456, accessToken: 'fixture' }))
  const calls = []
  const load = (...args) => {
    calls.push(args)
    return 'loaded'
  }
  const pending = retryPageAuthentication(page, load)
  assert.equal(retryPageAuthentication(page, load), pending)
  assert.equal(page.data.authError, '连接失败')
  assert.equal(await pending, 'loaded')
  assert.deepEqual(calls, [[456]])
  assert.equal(page.data.authError, '')
  assert.equal(page.data.authRetrying, false)
  assert.equal(page._authRetry, null)
})

test('a retry with no session payload still supports a zero-argument loader', async () => {
  const page = createPage(async () => {})
  assert.equal(await retryPageAuthentication(page, () => 'loaded'), 'loaded')
  assert.equal(page.data.loading, true)
})

test('a failed retry never calls the loader and allows another attempt', async () => {
  let attempts = 0
  const page = createPage(async () => {
    if (++attempts === 1) throw new Error('登录超时')
    return { loginAt: 789 }
  })
  const calls = []
  const load = loginAt => calls.push(loginAt)
  assert.equal(await retryPageAuthentication(page, load), null)
  assert.deepEqual(calls, [])
  assert.equal(page.data.authError, '登录超时')
  assert.equal(page.data.authRetrying, false)
  await retryPageAuthentication(page, load)
  assert.deepEqual(calls, [789])
})
