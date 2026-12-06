const gray = ['#f7f8fa', '#e9ecef', '#dee2e6', '#ced4da', '#adb5bd', '#6c757d', '#495057', '#343a40', '#212529']
const white = '#ffffff'
const surfaceMuted = '#f0f0f0'

export const uiColors = {
	white,
	black: '#000000',
	textPrimary: '#2c3e50',
	textSecondary: gray[5],
	textTertiary: gray[4],
	textDisabled: gray[3],
	textMuted: '#9ca3af',
	bgPage: gray[0],
	bgCard: white,
	bgDisabled: gray[1],
	border: gray[1],
	borderLight: gray[0],
	borderDark: gray[2],
	borderSubtle: surfaceMuted,
	surfaceMuted,
	secondary: '#35495e',
	secondaryLight: '#4a5f7a',
	success: '#42b983',
	warning: '#f39c12',
	danger: '#e74c3c',
	info: '#3498db',
	authText: '#1f2d26',
	authBorder: '#d9e4db'
}

export const priorityColors = {
	0: { color: '#6b7280', bg: '#f3f4f6' },
	1: { color: '#3b82f6', bg: '#eff6ff' },
	2: { color: '#d97706', bg: '#fef3c7' },
	3: { color: '#dc2626', bg: '#fee2e2' }
}

export const themes = {
	default: {
		label: 'Vue 绿', primary: uiColors.success, light: '#5fd89f', lighter: '#7de3b3', dark: '#359568', darker: '#2a7a53',
		hover: '#f0fdf7', active: '#e6fcf5', soft: '#d1f7e8', text: '#23744e', strong: '#216144', muted: '#3f6855', border: '#b7d8c4',
		headerBg: '#d8efe1', headerStart: '#e3f4e9', headerEnd: '#c8e9d6', headerBorder: '#c3dfce', headerTitle: '#193d30',
		authStart: '#f4f7f4', authEnd: '#eef3ef', projectStart: '#fafdfb'
	},
	blue: {
		label: '晴空蓝', primary: '#2878c8', light: '#55a4e8', lighter: '#83bff0', dark: '#2064ad', darker: '#194d89',
		hover: '#f1f8ff', active: '#e5f2ff', soft: '#d5eaff', text: '#1f558e', strong: '#1b4574', muted: '#415f7d', border: '#b9d1eb',
		headerBg: '#dcecff', headerStart: '#e8f3ff', headerEnd: '#c9e2fc', headerBorder: '#c0d7ef', headerTitle: '#173c63',
		authStart: '#f3f7fc', authEnd: '#edf3f9', projectStart: '#f1f8ff'
	}
}

/**
 * 将十六进制色值转换成逗号分隔的 RGB 通道，供 CSS 使用。
 * @param {string} color 带 # 的六位十六进制色值。
 */
function colorChannels(color) {
	return [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16)).join(', ')
}

/**
 * 为十六进制色值添加透明度，返回 CSS rgba 色值。
 * @param {string} color 带 # 的六位十六进制色值。
 * @param {number} opacity 透明度通道，0 为全透明、1 为不透明。
 */
export function getColorWithOpacity(color, opacity) {
	return `rgba(${colorChannels(color)}, ${opacity})`
}

/**
 * 由起止颜色生成 CSS 线性渐变。
 * @param {string} first 起始颜色。
 * @param {string} last 结束颜色。
 * @param {string} direction CSS 渐变方向，默认从左到右。
 */
export function getGradient(first, last, direction = 'to right') {
	return `linear-gradient(${direction}, ${first}, ${last})`
}

/**
 * 将主题色板映射为可应用到界面的 CSS 变量，派生渐变和阴影。
 * @param {Object} color 单个主题的完整色板。
 */
export function themeVariables(color) {
	return {
		'--color-primary': color.primary,
		'--color-primary-light': color.light,
		'--color-primary-lighter': color.lighter,
		'--color-primary-dark': color.dark,
		'--color-primary-darker': color.darker,
		'--color-primary-rgb': colorChannels(color.primary),
		'--color-bg-hover': color.hover,
		'--color-bg-active': color.active,
		'--color-accent-soft': color.soft,
		'--color-accent-text': color.text,
		'--color-accent-strong': color.strong,
		'--color-accent-muted': color.muted,
		'--color-accent-border': color.border,
		'--color-accent-a12': getColorWithOpacity(color.primary, 0.12),
		'--color-accent-a60': getColorWithOpacity(color.primary, 0.6),
		'--color-header-bg': color.headerBg,
		'--color-header-border': color.headerBorder,
		'--color-header-title': color.headerTitle,
		'--color-auth-bg-start': color.authStart,
		'--theme-gradient-auth': getGradient(color.authStart, color.authEnd, 'to bottom'),
		'--theme-gradient-primary': getGradient(color.primary, color.dark, 'to bottom right'),
		'--theme-gradient-secondary': getGradient(color.primary, uiColors.secondary, 'to bottom right'),
		'--theme-gradient-light': getGradient(color.primary, color.light, 'to bottom right'),
		'--theme-gradient-header': getGradient(color.headerStart, color.headerEnd),
		'--theme-gradient-projects': getGradient(color.projectStart, uiColors.bgPage, 'to bottom'),
		'--theme-gradient-accent-surface': getGradient(color.hover, color.active, 'to bottom right'),
		'--shadow-primary': `0 4px 14px 0 ${getColorWithOpacity(color.primary, 0.2)}`,
		'--shadow-primary-lg': `0 8px 24px 0 ${getColorWithOpacity(color.primary, 0.25)}`
	}
}

export const fixedColorVariables = {
	// 将通用色板的驼峰键名 name 转为短横线命名，保留原色值 value。
	...Object.fromEntries(Object.entries(uiColors).map(([name, value]) => [
		'--color-' + name.replace(/[A-Z]/g, char => '-' + char.toLowerCase()), value
	])),
	...Object.fromEntries(gray.map((value, index) => [`--color-gray-${index + 1}`, value])),
	'--color-secondary-dark': uiColors.textPrimary,
	'--theme-gradient-neutral': getGradient(gray[5], gray[6], 'to bottom right'),
	'--theme-gradient-log-update': getGradient(uiColors.info, '#2980b9', 'to bottom right'),
	'--theme-gradient-log-delete': getGradient(uiColors.danger, '#c0392b', 'to bottom right')
}
