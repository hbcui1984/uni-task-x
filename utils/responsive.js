/**
 * 响应式布局工具函数
 */

// 屏幕宽度断点常量
export const BREAKPOINTS = {
	SMALL_MOBILE: 375,  // 小屏手机 (iPhone SE 等)
	MOBILE: 768,        // 移动端
	TABLET: 800,        // 平板/窄屏PC
	LARGE_TABLET: 992,  // 大平板
	DESKTOP: 1200       // 宽屏PC
}

/**
 * 按窗口宽度为工作区列表选择水平留白。
 * @param {number} width 当前窗口宽度，单位为像素。
 */
export function getWorkspaceListGutter(width) {
	// 宽屏桌面使用最大留白，其余窗口按平板断点在两档间切换。
	if (width >= BREAKPOINTS.DESKTOP) return 32
	return width >= BREAKPOINTS.TABLET ? 24 : 16
}

/**
 * 获取当前屏幕宽度
 * @returns {number} 屏幕宽度（像素）
 */
export function getWindowWidth() {
	const systemInfo = uni.getSystemInfoSync()
	return systemInfo.windowWidth
}

/**
 * 判断是否为宽屏（>=800px）
 * 适用于 PC 端与移动端布局切换
 * @returns {boolean}
 */
export function isWideScreen() {
	return getWindowWidth() >= BREAKPOINTS.TABLET
}

/**
 * 判断是否为小屏手机（<=375px）
 * 适用于 iPhone SE 等小屏设备的特殊处理
 * @returns {boolean}
 */
export function isSmallMobile() {
	return getWindowWidth() <= BREAKPOINTS.SMALL_MOBILE
}

/**
 * 判断是否为移动端（<768px）
 * @returns {boolean}
 */
export function isMobile() {
	return getWindowWidth() < BREAKPOINTS.MOBILE
}

/**
 * 判断是否为桌面端（>=1200px）
 * @returns {boolean}
 */
export function isDesktop() {
	return getWindowWidth() >= BREAKPOINTS.DESKTOP
}

/**
 * 创建响应式计算属性 mixin
 * 可在组件中使用 mixins: [responsiveMixin] 引入
 */
export const responsiveMixin = {
	computed: {
		/** 供组件读取当前窗口是否达到宽屏断点。 */
		isWideScreen() {
			return isWideScreen()
		},
		/** 供组件判断是否启用小屏手机的紧凑布局。 */
		isSmallMobile() {
			return isSmallMobile()
		},
		/** 供组件读取当前窗口是否处于移动端断点。 */
		isMobile() {
			return isMobile()
		},
		/** 供组件判断当前窗口是否达到桌面断点。 */
		isDesktop() {
			return isDesktop()
		}
	}
}

export default {
	BREAKPOINTS,
	getWindowWidth,
	isWideScreen,
	isSmallMobile,
	isMobile,
	isDesktop,
	responsiveMixin
}
