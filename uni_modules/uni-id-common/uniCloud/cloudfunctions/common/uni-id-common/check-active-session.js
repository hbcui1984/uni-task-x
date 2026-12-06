const { createInstance } = require('./index.js')

/**
 * 原生验签成功后复核会话有效性。user 是最新账号记录，token 是已验签令牌，iat 是签发时间（秒）。
 * 从 uni-id-common 1.0.10 起，令牌必须存在于用户的令牌列表。
 */
function isActiveSession (user, token, iat) {
  // 优先拒绝不可用账号、无效签发时间，以及早于会话撤销时间的令牌。
  if (!user || (user.status !== undefined && user.status !== 0) ||
    !Number.isFinite(iat) || user.valid_token_date > iat * 1000) return false
  if (Array.isArray(user.token) && user.token.includes(token)) return true

  // 原生响应会去掉 uniIdVersion，从已验签的原始令牌读取版本。
  try {
    const { uniIdVersion } = JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString('utf8'))
    // 兼容未带版本的旧令牌。无法识别的版本不适用旧版豁免。
    if (uniIdVersion === undefined) return true
    const version = typeof uniIdVersion === 'string' && uniIdVersion.match(/^(\d+)\.(\d+)\.(\d+)/)
    if (!version) return false
    const [major, minor, patch] = version.slice(1).map(Number)
    return major === 0 || (major === 1 && minor === 0 && patch < 10)
  } catch (_) {
    return false
  }
}

/** 使用原生配置 options 创建会话检查代理，供云对象和客户端数据库统一校验令牌。 */
function createActiveSessionInstance (options) {
  const instance = createInstance(options)
  return new Proxy(instance, {
    /** 处理实例属性读取。target 是原生实例，key 是请求属性，仅包装工厂和令牌校验。 */
    get (target, key) {
      if (key === 'createInstance') return createActiveSessionInstance
      if (key !== 'checkToken') return Reflect.get(target, key)
      /** 校验令牌 token 并复核数据库会话。options 是原生校验选项，包含是否允许自动刷新。 */
      return async function (token, options = {}) {
        // 先验签但不签发新令牌，待确认账号与会话仍有效后才按调用者选项刷新。
        const payload = await target.checkToken(token, { ...options, autoRefresh: false })
        if (payload.errCode) return payload

        const invalid = { errCode: 'uni-id-check-token-failed', errMsg: '登录状态已失效', code: 30202 }
        if (typeof payload.uid !== 'string' || !payload.uid || !Number.isFinite(payload.iat)) return invalid
        const { data: [user] } = await uniCloud.database().collection('uni-id-users').doc(payload.uid)
          .field({ status: true, valid_token_date: true, token: true }).get()
        // 使用数据库最新的状态和撤销信息拦截已失效的会话。
        if (!isActiveSession(user, token, payload.iat)) return invalid

        return options.autoRefresh === false ? payload : target.checkToken(token, options)
      }
    }
  })
}

module.exports = { createInstance: createActiveSessionInstance, isActiveSession }
