import { loginPage } from '@/uni_modules/uni-id-pages-x/pages/auth-form.js'

export function openProfile(hasLogin) {
	uni.navigateTo({ url: hasLogin ? '/uni_modules/uni-id-pages-x/pages/userinfo/userinfo' : loginPage })
}
