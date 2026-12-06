/** 读取窗口宽度和状态栏高度，并提供缺省尺寸及移动端布局标记。 */
export function getLayoutMetrics() {
	const systemInfo = uni.getSystemInfoSync()
	const windowWidth = systemInfo.windowWidth || 375

	return {
		safeAreaTop: systemInfo.statusBarHeight || 0,
		windowWidth,
		isMobile: windowWidth <= 767
	}
}
