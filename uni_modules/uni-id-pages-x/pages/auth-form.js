import config from '../config.uts'
import { loginSuccess } from '../common/common.uts'
import { onMounted, onUnmounted } from 'vue'
import { themeColors } from '@/common/theme.js'

export const loginPage = '/uni_modules/uni-id-pages-x/pages/login/login'
export const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const mobilePattern = /^1\d{10}$/

export const loginTypes = config.loginTypes
export const isAdmin = config.isAdmin === true

// 检查云对象结果 result，错误时原样抛出，缺少结果时补充可显示的错误。
export function requireSuccess(result) {
	if (result?.errCode !== 0) throw result ?? new Error('服务未返回结果')
}

// 校验登录回执 result 的错误码和用户 ID，再交给公共流程恢复会话。
export function finishLogin(result) {
	requireSuccess(result)
	if (!result.uid) throw new Error('登录结果缺少用户信息')
	loginSuccess(result)
}

// 显示错误对象 error 中的提示，无法取得消息时使用文案 fallback。
export function showError(error, fallback) {
	uni.showToast({ title: error?.errMsg || error?.message || fallback, icon: 'none' })
}

// 聚焦校验未通过的输入组件 field，显示提示 message 并返回 false 供调用方中止提交。
export function fieldError(field, message) {
	field?.setFocus(true)
	showError(null, message)
	return false
}

// 为当前网页注册回车处理，submit 是页面需要执行的表单提交回调。
export function usePageEnter(submit) {
	// #ifdef WEB
	let page
	// 从键盘事件 event 识别可提交的回车，避开输入控件、输入法及当前页之外的事件。
	function onKey(event) {
		if (event.key !== 'Enter' || event.repeat || event.isComposing || event.defaultPrevented) return
		if (event.target !== document && event.target !== document.body && event.target !== document.documentElement) return
		const pages = getCurrentPages()
		// 同一表单可能留在页面栈中，仅让栈顶表单提交。
		if (pages[pages.length - 1] !== page) return
		event.preventDefault()
		submit()
	}
	// 挂载后记录所属页面，卸载时移除它的键盘监听。
	onMounted(() => {
		const pages = getCurrentPages()
		page = pages[pages.length - 1]
		document.addEventListener('keydown', onKey)
	})
	onUnmounted(() => document.removeEventListener('keydown', onKey))
	// #endif
}

// 从云端或客户端错误 error 判断是否要显示或刷新图形验证码。
export function needsCaptcha(error) {
	const code = error?.errCode || error?.code
	return code === 'uni-id-captcha-required' || code === 'uni-captcha-verify-fail'
}

// 打开认证模块内的相对路径 path，replace 为 true 时替换当前页，并沿用原回跳目标。
export function openAuthPage(path, replace = false) {
	const pages = getCurrentPages()
	const redirect = pages[pages.length - 1]?.options?.uniIdRedirectUrl
	let url = '/uni_modules/uni-id-pages-x/pages/' + path
	if (redirect) url += (url.includes('?') ? '&' : '?') + 'uniIdRedirectUrl=' + encodeURIComponent(redirect)
	if (replace) uni.redirectTo({ url })
	else uni.navigateTo({ url })
}

// 优先回到栈内现有登录页，栈内无登录页时以登录页替换当前路由。
export function backToLogin() {
	const pages = getCurrentPages()
	// 从当前页下方倒查最近的登录页，避免重复创建登录入口。
	for (let i = pages.length - 2; i >= 0; i--) {
		if (pages[i].route === loginPage.slice(1)) {
			uni.navigateBack({ delta: pages.length - 1 - i })
			return
		}
	}
	openAuthPage('login/login', true)
}

// 提示密码已重置，用户确认后返回登录页使用新密码登录。
export function passwordResetSuccess() {
	uni.showModal({
		title: '密码已重置', content: '请使用新密码登录', showCancel: false,
		confirmText: '返回登录', confirmColor: themeColors.value.primary, success: backToLogin
	})
}
