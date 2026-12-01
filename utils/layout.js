export function getLayoutMetrics() {
	const systemInfo = uni.getSystemInfoSync()
	const windowWidth = systemInfo.windowWidth || 375

	return {
		safeAreaTop: systemInfo.statusBarHeight || 0,
		windowWidth,
		isMobile: windowWidth <= 767
	}
}
