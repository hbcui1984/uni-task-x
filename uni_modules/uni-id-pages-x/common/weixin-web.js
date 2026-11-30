const pendingKey = 'uni-id-pages-x:weixin:pending'

export function webWeixinAppId(config) {
	const inWeChat = /MicroMessenger/i.test(window.navigator.userAgent)
	const appId = inWeChat ? config?.h5 : config?.web
	return /^wx[a-z0-9]{16}$/i.test(appId) ? appId : ''
}

export function startWebWeixin(config) {
	const appId = webWeixinAppId(config)
	if (!appId) throw new Error('请配置微信登录 AppID')
	const nonce = Array.from(window.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
	const callback = new URL(window.location.href)
	const returnTo = callback.searchParams.get('uniIdRedirectUrl')
	callback.search = ''
	callback.hash = ''
	callback.searchParams.set('type', 'weixin')
	if (returnTo) callback.searchParams.set('uniIdRedirectUrl', returnTo)
	window.sessionStorage.setItem(pendingKey, JSON.stringify({ nonce, started: Date.now() }))
	const inWeChat = /MicroMessenger/i.test(window.navigator.userAgent)
	const url = new URL(inWeChat ? 'https://open.weixin.qq.com/connect/oauth2/authorize' : 'https://open.weixin.qq.com/connect/qrconnect')
	url.search = new URLSearchParams({ appid: appId, redirect_uri: callback.href, response_type: 'code', scope: inWeChat ? 'snsapi_userinfo' : 'snsapi_login', state: nonce }).toString()
	url.hash = 'wechat_redirect'
	window.location.assign(url.href)
}

export function takeWebWeixinCode() {
	const url = new URL(window.location.href)
	if (url.searchParams.get('type') !== 'weixin' || (!url.searchParams.has('state') && !url.searchParams.has('code'))) return null
	const state = url.searchParams.get('state')
	const code = url.searchParams.get('code')
	url.searchParams.delete('state')
	url.searchParams.delete('code')
	window.history.replaceState(window.history.state, '', url.href)
	const saved = JSON.parse(window.sessionStorage.getItem(pendingKey) || 'null')
	if (!state || !saved || state !== saved.nonce || Date.now() - saved.started > 10 * 60 * 1000) {
		throw new Error('微信授权已失效，请重新登录')
	}
	window.sessionStorage.removeItem(pendingKey)
	if (!code) throw new Error('已取消微信授权')
	return code
}
