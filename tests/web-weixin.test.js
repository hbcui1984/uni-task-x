import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startWebWeixin, takeWebWeixinCode, webWeixinAppId } from '../uni_modules/uni-id-pages-x/common/weixin-web.js'

const config = { h5: 'wx1111111111111111', web: 'wx2222222222222222' }
const loginUrl = 'https://app.example/uni_modules/uni-id-pages-x/pages/login/login?uniIdRedirectUrl=%2Fpages%2Fopendb-task%2Flist%3Fid%3D1'

beforeEach(() => {
	const storage = new Map()
	vi.stubGlobal('window', {
		navigator: { userAgent: 'Chrome' },
		location: { href: loginUrl, assign: vi.fn() },
		history: { state: {}, replaceState: vi.fn() },
		crypto: webcrypto,
		sessionStorage: {
			getItem: key => storage.get(key) ?? null,
			setItem: (key, value) => storage.set(key, value),
			removeItem: key => storage.delete(key)
		}
	})
})

afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

function begin() {
	startWebWeixin(config)
	const authorize = new URL(window.location.assign.mock.lastCall[0])
	const callback = new URL(authorize.searchParams.get('redirect_uri'))
	callback.searchParams.set('state', authorize.searchParams.get('state'))
	callback.searchParams.set('code', 'test-code')
	window.location.href = callback.href
	return { authorize, callback }
}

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
	const changed = new URL(callback)
	changed.searchParams.set('state', 'unrelated')
	window.location.href = changed.href
	expect(() => takeWebWeixinCode()).toThrow('微信授权已失效')
	window.location.href = callback.href
	vi.advanceTimersByTime(11 * 60 * 1000)
	expect(() => takeWebWeixinCode()).toThrow('微信授权已失效')
})
