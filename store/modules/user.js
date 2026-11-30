import { mutations } from '@/uni_modules/uni-id-pages-x/store.uts'
export default {
    namespaced: true,
    state: {},
    mutations: {},
    actions: {
		getUserInfo() {
			return mutations.updateUserInfo(null)
		}
	}
}
