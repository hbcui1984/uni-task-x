import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startWebWeixin, takeWebWeixinCode, webWeixinAppId } from '../uni_modules/uni-id-pages-x/common/weixin-web.js'

const config = { h5: 'wx1111111111111111', web: 'wx2222222222222222' }
const loginUrl = 'https://app.example/uni_modules/uni-id-pages-x/pages/login/login?uniIdRedirectUrl=%2Fpages%2Fopendb-task%2Flist%3Fid%3D1'

// 为每条用例提供独立的浏览器状态，记录跳转及历史替换，避免发起真实授权。
beforeEach(() => {
	const storage = new Map()
	vi.stubGlobal('window', {
		navigator: { userAgent: 'Chrome' },
		location: { href: loginUrl, assign: vi.fn() },
		history: { state: {}, replaceState: vi.fn() },
		crypto: webcrypto,
		sessionStorage: {
			/** 读取键 key 对应的会话存储项，缺失时模拟浏览器的 null。 */
			getItem: key => storage.get(key) ?? null,
			/** 将键 key 和会话存储值 value 写入当前用例的内存存储。 */
			setItem: (key, value) => storage.set(key, value),
			/** 将键 key 对应的会话存储项移除。 */
			removeItem: key => storage.delete(key)
		}
	})
})

// 恢复时钟和全局环境，避免授权过期测试影响后续用例。
afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

/** 发起模拟微信登录，从授权地址生成并设置同一会话的回调页面 URL。 */
function begin() {
	startWebWeixin(config)
	const authorize = new URL(window.location.assign.mock.lastCall[0])
	const callback = new URL(authorize.searchParams.get('redirect_uri'))
	callback.searchParams.set('state', authorize.searchParams.get('state'))
	callback.searchParams.set('code', 'test-code')
	window.location.href = callback.href
	return { authorize, callback }
}

// 按 ua 切换浏览器，用 key、path 和 scope 分别核对应用配置、授权端点及授权范围。
it.each([
	['Chrome', 'web', '/connect/qrconnect', 'snsapi_login'],
	['MicroMessenger', 'h5', '/connect/oauth2/authorize', 'snsapi_userinfo']
])('选择 %s 的微信应用并保留原业务页', (ua, key, path, scope) => {
	window.navigator.userAgent = ua
	const { authorize, callback } = begin()
	expect(authorize.origin).toBe('https://open.weixin.qq.com')
	expect(authorize.pathname).toBe(path)
	expect(authorize.searchParams.get('appid')).toBe(config[key])
	expect(authorize.searchParams.get('scope')).toBe(scope)
	expect(callback.searchParams.get('uniIdRedirectUrl')).toBe('/pages/opendb-task/list?id=1')
	expect(takeWebWeixinCode()).toBe('test-code')
	expect(new URL(window.history.replaceState.mock.lastCall[2]).searchParams.has('code')).toBe(false)
	expect(() => takeWebWeixinCode()).toThrow('微信授权已失效')
})

it('没有有效 AppID 时不展示或发起微信登录', () => {
	const empty = { h5: '', web: 'xxxxxx' }
	expect(webWeixinAppId(empty)).toBe('')
	expect(() => startWebWeixin(empty)).toThrow('AppID')
	expect(window.location.assign).not.toHaveBeenCalled()
})

it('只接受同一标签页在有效期内发起的授权回调', () => {
	vi.useFakeTimers()
	const { callback } = begin()
	// 先用不匹配的 state 检查会话关联，再用原回调检查过期处理。
	const changed = new URL(callback)
	changed.searchParams.set('state', 'unrelated')
	window.location.href = changed.href
	expect(() => takeWebWeixinCode()).toThrow('微信授权已失效')
	window.location.href = callback.href
	vi.advanceTimersByTime(11 * 60 * 1000)
	expect(() => takeWebWeixinCode()).toThrow('微信授权已失效')
})
