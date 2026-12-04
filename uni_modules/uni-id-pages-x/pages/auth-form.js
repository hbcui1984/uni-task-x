import config from '../config.uts'
import { loginSuccess } from '../common/common.uts'
import { onMounted, onUnmounted } from 'vue'
import { themeColors } from '@/common/theme.js'

export const loginPage = '/uni_modules/uni-id-pages-x/pages/login/login'
export const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const mobilePattern = /^1\d{10}$/

export const loginTypes = config.loginTypes
export const isAdmin = config.isAdmin === true

export function requireSuccess(result) {
	if (result?.errCode !== 0) throw result ?? new Error('服务未返回结果')
}

export function finishLogin(result) {
	requireSuccess(result)
	if (!result.uid) throw new Error('登录结果缺少用户信息')
	loginSuccess(result)
}

export function showError(error, fallback) {
	uni.showToast({ title: error?.errMsg || error?.message || fallback, icon: 'none' })
}

export function fieldError(field, message) {
	field?.setFocus(true)
	showError(null, message)
	return false
}

// 输入框由原生 confirm 处理。焦点回到网页本身时，只让当前可见表单响应回车。
export function usePageEnter(submit) {
	// #ifdef WEB
	let page
	function onKey(event) {
		if (event.key !== 'Enter' || event.repeat || event.isComposing || event.defaultPrevented) return
		if (event.target !== document && event.target !== document.body && event.target !== document.documentElement) return
		const pages = getCurrentPages()
		if (pages[pages.length - 1] !== page) return
		event.preventDefault()
		submit()
	}
	onMounted(() => {
		const pages = getCurrentPages()
		page = pages[pages.length - 1]
		document.addEventListener('keydown', onKey)
	})
	onUnmounted(() => document.removeEventListener('keydown', onKey))
	// #endif
}

export function needsCaptcha(error) {
	const code = error?.errCode || error?.code
	return code === 'uni-id-captcha-required' || code === 'uni-captcha-verify-fail'
}

export function openAuthPage(path, replace = false) {
	const pages = getCurrentPages()
	const redirect = pages[pages.length - 1]?.options?.uniIdRedirectUrl
	let url = '/uni_modules/uni-id-pages-x/pages/' + path
	if (redirect) url += (url.includes('?') ? '&' : '?') + 'uniIdRedirectUrl=' + encodeURIComponent(redirect)
	if (replace) uni.redirectTo({ url })
	else uni.navigateTo({ url })
}

export function backToLogin() {
	const pages = getCurrentPages()
	for (let i = pages.length - 2; i >= 0; i--) {
		if (pages[i].route === loginPage.slice(1)) {
			uni.navigateBack({ delta: pages.length - 1 - i })
			return
		}
	}
	openAuthPage('login/login', true)
}

export function passwordResetSuccess() {
	uni.showModal({
		title: '密码已重置', content: '请使用新密码登录', showCancel: false,
		confirmText: '返回登录', confirmColor: themeColors.value.primary, success: backToLogin
	})
}
