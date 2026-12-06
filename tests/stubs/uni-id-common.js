/**
 * uni-id-common 的测试替身。
 *
 * 通过 setup.js 中的 Module._resolveFilename hook，
 * 云函数里 require('uni-id-common') 会被重定向到这里。
 *
 * 注意：本文件可能被以两种方式加载（ESM import / CJS require），
 * 因此 mockCheckToken 状态放在 globalThis 上以确保两份副本共享同一状态。
 */
/** 获取 ESM 和 CJS 共用的令牌校验替身状态，首次访问时初始化。 */
function getStore() {
  // 仅在全局未初始化时设置默认校验，避免覆盖另一入口安装的处理函数。
  if (!globalThis.__uniIdCommonStubStore) {
    globalThis.__uniIdCommonStubStore = {
      /** 将测试令牌 token 直接作为 uid，模拟校验通过。 */
      checkToken: async (token) => ({ uid: token, errCode: 0 })
    }
  }
  return globalThis.__uniIdCommonStubStore
}

/** 创建模拟 uni-id-common 实例，每次校验都使用当前共享处理函数。 */
function createInstance() {
  return {
    /** 将待校验的 token 转交给共享替身。 */
    checkToken: (token) => getStore().checkToken(token)
  }
}

/** 用测试指定的校验函数 fn 替换共享实现，以便模拟特定认证结果。 */
function setMockCheckToken(fn) {
  getStore().checkToken = fn
}

/** 恢复默认的令牌校验，隔离前一条用例安装的模拟结果。 */
function resetMockCheckToken() {
  // 默认校验将 token 原样作为 uid，返回校验成功。
  getStore().checkToken = async (token) => ({ uid: token, errCode: 0 })
}

module.exports = { createInstance, setMockCheckToken, resetMockCheckToken }
