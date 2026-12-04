import { computed, ref } from 'vue'
import { fixedColorVariables, getColorWithOpacity, themes, themeVariables, uiColors } from './color-tokens.js'
export { getColorWithOpacity, getGradient } from './color-tokens.js'

export const themeOptions = Object.entries(themes).map(([id, colors]) => ({ id, label: colors.label }))
export const successColor = uiColors.success
const themeId = ref('default')
export const themeColors = computed(() => themes[themeId.value])
let tabBarTheme = 'default'

export const themeStyle = computed(() => themeVariables(themeColors.value))

export function applyTheme(id) {
	// Existing installations may have the old "green" theme key.
	const nextId = themeOptions.some(option => option.id === id) ? id : 'default'
	themeId.value = nextId
	// #ifdef WEB
	if (typeof document !== 'undefined') {
		for (const [name, value] of Object.entries(themeStyle.value)) {
			document.documentElement.style.setProperty(name, value)
		}
		document.body?.setAttribute('data-theme', nextId)
	}
	// #endif
	return nextId
}

export function syncThemeTabBar() {
	const id = themeId.value
	if (tabBarTheme === id) return
	tabBarTheme = id
	const retryOnNextShow = () => { if (tabBarTheme === id) tabBarTheme = '' }
	uni.setTabBarStyle({ selectedColor: themeColors.value.primary, fail: retryOnNextShow })
	const suffix = id === 'default' ? '' : `_${id}`
	for (const [index, icon] of ['me', 'grid', 'notify', 'settings'].entries()) {
		uni.setTabBarItem({ index, selectedIconPath: `/static/tabbar/${icon}_active${suffix}.png`, fail: retryOnNextShow })
	}
}

export default {
	colors: {
		...uiColors,
		primary: themes.default.primary,
		primaryLight: themes.default.light,
		primaryLighter: themes.default.lighter,
		primaryDark: themes.default.dark,
		primaryDarker: themes.default.darker,

		secondaryDark: uiColors.textPrimary,
		...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`gray${i + 1}`, fixedColorVariables[`--color-gray-${i + 1}`]])),
		bgHover: themes.default.hover,
		bgActive: themes.default.active,
		shadow: getColorWithOpacity(themes.default.primary, 0.1),
		shadowDark: 'rgba(0, 0, 0, 0.1)',
	},

	// ===== 间距系统 (基于 4px) =====
	spacing: {
		xs: '4px',
		sm: '8px',
		md: '12px',
		base: '16px',
		lg: '20px',
		xl: '24px',
		xxl: '32px',
		xxxl: '48px',
	},

	// ===== 字体系统 =====
	typography: {
		// 字体大小
		fontSize: {
			xs: '12px',
			sm: '13px',
			base: '14px',
			md: '15px',
			lg: '16px',
			xl: '18px',
			xxl: '20px',
			xxxl: '24px',
			huge: '32px',
		},

		// 字重
		fontWeight: {
			light: 300,
			normal: 400,
			medium: 500,
			semibold: 600,
			bold: 700,
		},

		// 行高
		lineHeight: {
			tight: 1.2,
			normal: 1.5,
			relaxed: 1.75,
			loose: 2,
		},
	},

	// ===== 圆角 =====
	radius: {
		none: '0',
		sm: '4px',
		base: '6px',
		md: '8px',
		lg: '12px',
		xl: '16px',
		round: '50%',
		full: '9999px',
	},

	// ===== 阴影 =====
	shadows: {
		none: 'none',
		sm: '0 1px 2px 0 rgba(0, 0, 0, 0.05)',
		base: '0 1px 3px 0 rgba(0, 0, 0, 0.1), 0 1px 2px 0 rgba(0, 0, 0, 0.06)',
		md: '0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06)',
		lg: '0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -2px rgba(0, 0, 0, 0.05)',
		xl: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)',
		primary: themeVariables(themes.default)['--shadow-primary'],
		primaryLg: themeVariables(themes.default)['--shadow-primary-lg'],
	},

	// ===== 过渡动画 =====
	transition: {
		fast: 'all 0.15s ease',
		base: 'all 0.25s ease',
		slow: 'all 0.35s ease',

		// 具体属性
		color: 'color 0.25s ease',
		background: 'background-color 0.25s ease',
		border: 'border-color 0.25s ease',
		transform: 'transform 0.25s ease',
		opacity: 'opacity 0.25s ease',
	},

	// ===== Z-index 层级 =====
	zIndex: {
		dropdown: 1000,
		sticky: 1020,
		fixed: 1030,
		modalBackdrop: 1040,
		modal: 1050,
		popover: 1060,
		tooltip: 1070,
	},

	// ===== 断点 =====
	breakpoints: {
		xs: '0',
		sm: '576px',
		md: '768px',
		lg: '992px',
		xl: '1200px',
		xxl: '1400px',
	},
}
