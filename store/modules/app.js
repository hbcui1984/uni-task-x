import {
	uniAdminCacheKey
} from '../constants.js'
import { applyTheme } from '@/common/theme.js'

// #ifndef VUE3
const statConfig = require('uni-stat-config').default || require('uni-stat-config');
// #endif

export default {
	namespaced: true,
	state: {
		inited: false,
		navMenu: [],
		routes: [],
		theme: uni.getStorageSync(uniAdminCacheKey.theme) || 'default',
		// #ifndef VUE3
		appName: process.env.VUE_APP_NAME || '',
		appid: statConfig && statConfig.appid || '',
		// #endif
		// #ifdef VUE3
		appName: process.env.UNI_APP_NAME || '',
		appid: process.env.UNI_APP_ID || ''
		// #endif
	},
	mutations: {
		/** 将应用名称 appName 写入应用模块状态 state。 */
		SET_APP_NAME: (state, appName) => {
			state.appName = appName
		},
		/** 保存导航菜单 navMenu，并在应用模块状态 state 中标记初始化完成。 */
		SET_NAV_MENU: (state, navMenu) => {
			state.inited = true
			state.navMenu = navMenu
		},
		/** 将路由列表 routes 写入应用模块状态 state。 */
		SET_ROUTES: (state, routes) => {
			state.routes = routes
		},
		/** 应用请求的主题键 theme，将实际生效的值写入应用状态 state 和本地缓存。 */
		SET_THEME: (state, theme) => {
			state.theme = applyTheme(theme)
			uni.setStorageSync(uniAdminCacheKey.theme, state.theme)
		}
	},
	actions: {
		/**
		 * 初始化已登录用户的应用数据，从根 store 刷新用户资料。
		 * @param {Object} context Vuex 动作上下文，使用 dispatch 调用用户模块，commit 在此保留未用。
		 */
		init({
			commit,
			dispatch
		}) {
			dispatch('user/getUserInfo', null, {
				root: true
			})
		},
		/**
		 * 通过应用模块的 mutation 修改名称。
		 * @param {Object} context 提供 commit 的 Vuex 动作上下文。
		 * @param {string} appName 要应用的名称。
		 */
		setAppName({
			commit
		}, appName) {
			commit('SET_APP_NAME', appName)
		},
		/**
		 * 通过应用模块的 mutation 更新路由。
		 * @param {Object} context 提供 commit 的 Vuex 动作上下文。
		 * @param {Array} routes 新的路由列表。
		 */
		setRoutes({
			commit
		}, routes) {
			commit('SET_ROUTES', routes)
		}
	}
}
