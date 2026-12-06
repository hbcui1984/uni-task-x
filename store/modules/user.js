import { mutations } from '@/uni_modules/uni-id-pages-x/store.uts'
export default {
    namespaced: true,
    state: {},
    mutations: {},
    actions: {
		/** 从认证模块刷新当前用户资料，并返回刷新结果。 */
		getUserInfo() {
			return mutations.updateUserInfo(null)
		}
	}
}
