/**
 * 应用配置
 */

const { envVersion } = wx.getAccountInfoSync().miniProgram

module.exports = {
  // API基础地址
  API_BASE_URL: 'https://your-domain.example.com',
  DIRECT_API_BASE_URL: 'https://your-api-domain.example.com',
  // 微信已分别登记上传、下载域名。当前网络确认直连可用后才切换文件传输。
  DIRECT_MEDIA_ENABLED: true,
  CHANNEL_LABEL: { develop: '开发版', trial: '体验版', release: '正式版' }[envVersion] || '',

  // API超时时间（毫秒）
  REQUEST_TIMEOUT: 10000,

  // Token存储key
  TOKEN_KEY: 'token',
  USER_INFO_KEY: 'userInfo',
  USER_ID_KEY: 'user_id',
  AUTH_MODE_KEY: 'auth_mode',
  LEGACY_AUTH_MODE_KEY: 'authMode',
  AUTH_SESSION_KEY: 'authSessionV2',
  PREVIEW_LOGIN_KEY: 'nutritionPreviewLogin',
  PREVIEW_SNAPSHOT: 'nutrition:topPreviews',
  AUTH_STORAGE_VERSION_KEY: 'authStorageVersion',
  AUTH_STORAGE_VERSION: 2,
  AUTH_MODE: 'fixed_miniprogram',
  AUTH_EXPIRY_SKEW_MS: 30 * 1000,

  // 应用信息
  APP_NAME: 'Health Assistant',
  APP_VERSION: '0.6.6'
}
