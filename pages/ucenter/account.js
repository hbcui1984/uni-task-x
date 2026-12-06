import { loginPage } from '@/uni_modules/uni-id-pages-x/pages/auth-form.js'

/**
 * 根据登录状态打开个人资料页或登录页。
 * @param hasLogin 当前是否已登录，决定要进入的页面。
 */
export function openProfile(hasLogin) {
	uni.navigateTo({ url: hasLogin ? '/uni_modules/uni-id-pages-x/pages/userinfo/userinfo' : loginPage })
}
