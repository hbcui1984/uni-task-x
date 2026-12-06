/**
 * 用户认证相关工具函数
 */

import { state } from '@/uni_modules/uni-id-pages-x/store.uts'

/**
 * 获取当前用户信息
 * @returns {Object} 用户信息对象，包含 _id, nickname 等字段
 */
export function getCurrentUser() {
	const uid = getCurrentUserId()
	// 会话无效时不读取缓存资料，有效时也只使用同一账号的资料。
	if (!uid) return {}
	return state.userInfo._id === uid ? state.userInfo : { _id: uid }
}

/**
 * 获取当前用户ID
 * @returns {string} 用户ID，未登录返回空字符串
 */
export function getCurrentUserId() {
	const session = uniCloud.getCurrentUserInfo()
	// 过期令牌即使带有 uid，也按未登录处理。
	return session.tokenExpired > Date.now() ? session.uid || '' : ''
}

/**
 * 获取当前用户昵称
 * @returns {string} 用户昵称
 */
export function getCurrentUserNickname() {
	const userInfo = getCurrentUser()
	return userInfo.nickname || ''
}

/**
 * 判断用户是否已登录
 * @returns {boolean} 当前会话是否有有效的用户 ID。
 */
export function isLoggedIn() {
	return !!getCurrentUserId()
}

/**
 * 检查当前用户是否是指定项目的管理员
 * @param {string[]} managers 项目管理员 ID 列表。
 * @returns {boolean|string} 非法列表返回 false，有合法列表但未登录时返回空字符串。
 */
export function isProjectManager(managers) {
	// 缺少管理员列表或数据类型不符时不授予管理权限。
	if (!managers || !Array.isArray(managers)) {
		return false
	}
	const userId = getCurrentUserId()
	return userId && managers.includes(userId)
}

export default {
	getCurrentUser,
	getCurrentUserId,
	getCurrentUserNickname,
	isLoggedIn,
	isProjectManager
}
