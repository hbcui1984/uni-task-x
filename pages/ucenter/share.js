/**
 * App 端提供系统分享和复制选项，其他端直接复制链接。
 * @param url 要分享或复制的链接。
 * @param summary 交给系统分享面板的说明文字。
 */
export function shareLink(url, summary) {
	// 未配置分享地址时不打开菜单，也不写入空内容。
	if (!url) {
		uni.showToast({ title: '尚未配置分享链接', icon: 'none' })
		return
	}
	// 将分享地址写入剪贴板，供非 App 端或主动选择复制时使用。
	const copy = () => uni.setClipboardData({
		data: url,
		// 剪贴板写入失败时提示用户。
		fail: () => uni.showToast({ title: '复制链接失败', icon: 'none' })
	})
	// #ifdef APP
	uni.showActionSheet({
		itemList: ['系统分享', '复制链接'],
		// tapIndex 为用户选择的菜单索引，第二项直接复制，第一项打开系统分享。
		success: ({ tapIndex }) => {
			if (tapIndex === 1) return copy()
			uni.shareWithSystem({
				type: 'text', href: url, summary,
				// err 为系统分享错误，用户主动取消时不提示，其他失败引导改用复制。
				fail: err => {
					if (err.errCode !== 1310600) uni.showToast({ title: '分享失败，可选择复制链接', icon: 'none' })
				}
			})
		}
	})
	// #endif
	// #ifndef APP
	copy()
	// #endif
}
