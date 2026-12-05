const { createInstance } = require('./index.js')

// 仅在原生 checkToken 验签成功后使用。1.0.10 起 uni-id-common 才要求令牌存在于用户的 token 数组。
function isActiveSession (user, token, iat) {
  if (!user || (user.status !== undefined && user.status !== 0) ||
    !Number.isFinite(iat) || user.valid_token_date > iat * 1000) return false
  if (Array.isArray(user.token) && user.token.includes(token)) return true

  // 原生响应会去掉 uniIdVersion，从已验签的原始令牌读取版本。
  try {
    const { uniIdVersion } = JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString('utf8'))
    if (uniIdVersion === undefined) return true
    const version = typeof uniIdVersion === 'string' && uniIdVersion.match(/^(\d+)\.(\d+)\.(\d+)/)
    if (!version) return false
    const [major, minor, patch] = version.slice(1).map(Number)
    return major === 0 || (major === 1 && minor === 0 && patch < 10)
  } catch (_) {
    return false
  }
}

// 云对象和 clientDB 均通过 uni-id-common 入口校验令牌。
function createActiveSessionInstance (options) {
  const instance = createInstance(options)
  return new Proxy(instance, {
    get (target, key) {
      if (key === 'createInstance') return createActiveSessionInstance
      if (key !== 'checkToken') return Reflect.get(target, key)
      return async function (token, options = {}) {
        const payload = await target.checkToken(token, { ...options, autoRefresh: false })
        if (payload.errCode) return payload

        const invalid = { errCode: 'uni-id-check-token-failed', errMsg: '登录状态已失效', code: 30202 }
        if (typeof payload.uid !== 'string' || !payload.uid || !Number.isFinite(payload.iat)) return invalid
        const { data: [user] } = await uniCloud.database().collection('uni-id-users').doc(payload.uid)
          .field({ status: true, valid_token_date: true, token: true }).get()
        if (!isActiveSession(user, token, payload.iat)) return invalid

        return options.autoRefresh === false ? payload : target.checkToken(token, options)
      }
    }
  })
}

module.exports = { createInstance: createActiveSessionInstance, isActiveSession }
