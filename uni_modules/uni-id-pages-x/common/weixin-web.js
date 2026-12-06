const pendingKey = 'uni-id-pages-x:weixin:pending'

// 从微信登录配置 config 选取当前浏览器适用的 AppID，格式无效时返回空字符串。
export function webWeixinAppId(config) {
	const inWeChat = /MicroMessenger/i.test(window.navigator.userAgent)
	const appId = inWeChat ? config?.h5 : config?.web
	return /^wx[a-z0-9]{16}$/i.test(appId) ? appId : ''
}

// 用微信登录配置 config 构建授权链接，保存本次回跳校验状态后跳转。
export function startWebWeixin(config) {
	const appId = webWeixinAppId(config)
	if (!appId) throw new Error('请配置微信登录 AppID')
	const nonce = Array.from(window.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
	const callback = new URL(window.location.href)
	const returnTo = callback.searchParams.get('uniIdRedirectUrl')
	callback.search = ''
	callback.hash = ''
	callback.searchParams.set('type', 'weixin')
	// 清理授权页查询参数时保留原始登录目的地。
	if (returnTo) callback.searchParams.set('uniIdRedirectUrl', returnTo)
	window.sessionStorage.setItem(pendingKey, JSON.stringify({ nonce, started: Date.now() }))
	const inWeChat = /MicroMessenger/i.test(window.navigator.userAgent)
	const url = new URL(inWeChat ? 'https://open.weixin.qq.com/connect/oauth2/authorize' : 'https://open.weixin.qq.com/connect/qrconnect')
	url.search = new URLSearchParams({ appid: appId, redirect_uri: callback.href, response_type: 'code', scope: inWeChat ? 'snsapi_userinfo' : 'snsapi_login', state: nonce }).toString()
	url.hash = 'wechat_redirect'
	window.location.assign(url.href)
}

// 识别并消费微信授权回跳，普通访问返回 null，回跳校验失败或取消授权时抛错。
export function takeWebWeixinCode() {
	const url = new URL(window.location.href)
	// 普通登录页加载不应读取或消耗本次授权状态。
	if (url.searchParams.get('type') !== 'weixin' || (!url.searchParams.has('state') && !url.searchParams.has('code'))) return null
	const state = url.searchParams.get('state')
	const code = url.searchParams.get('code')
	// 先清理地址栏中的一次性参数，避免刷新时反复处理同一回跳。
	url.searchParams.delete('state')
	url.searchParams.delete('code')
	window.history.replaceState(window.history.state, '', url.href)
	const saved = JSON.parse(window.sessionStorage.getItem(pendingKey) || 'null')
	// 只接受与本标签页发起的授权一致且仍在有效期内的回跳。
	if (!state || !saved || state !== saved.nonce || Date.now() - saved.started > 10 * 60 * 1000) {
		throw new Error('微信授权已失效，请重新登录')
	}
	window.sessionStorage.removeItem(pendingKey)
	// 状态有效但无授权码代表用户取消，已消费的状态不再使用。
	if (!code) throw new Error('已取消微信授权')
	return code
}
