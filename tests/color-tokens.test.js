import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { fixedColorVariables, themes, themeVariables, uiColors } from '../common/color-tokens.js'

const root = fileURLToPath(new URL('..', import.meta.url))

it('keeps Sass and initial tab bar colors in sync with the palette', () => {
	expect(() => execFileSync(process.execPath, ['scripts/sync-color-tokens.mjs', '--check'], { cwd: root })).not.toThrow()
})

// 用默认色板的变量名校验所有可切换主题，防止主题覆盖固定色板。
it('projects the same variable names for every palette and keeps status colors independent', () => {
	const defaults = themeVariables(themes.default)
	// 逐个主题验证变量集合、主色来源及固定色变量的隔离。
	for (const theme of Object.values(themes)) {
		const variables = themeVariables(theme)
		expect(Object.keys(variables)).toEqual(Object.keys(defaults))
		expect(variables['--color-primary']).toBe(theme.primary)
		// 固定色不应出现在任何可切换主题生成的变量集合中。
		for (const name of Object.keys(fixedColorVariables)) expect(variables).not.toHaveProperty(name)
	}
})

it('uses tokens for shared colors in business views', () => {
	const colors = ['textPrimary', 'textSecondary', 'textTertiary', 'textMuted', 'bgPage', 'border', 'borderSubtle', 'danger', 'authBorder', 'authText']
	const rawColor = new RegExp(`(?:${colors.map(name => uiColors[name]).join('|')})(?![\\da-f])`, 'i')
	const violations = []
	// 遍历业务页面和组件目录，收集直接使用指定通用色值的视图和样式文件。
	for (const dir of ['pages', 'components', 'windows', 'uni_modules/uni-id-pages-x']) {
		// 跳过其他扩展名，只扫描可能声明界面颜色的文件。
		for (const entry of readdirSync(resolve(root, dir), { recursive: true })) {
			if (!/\.(uvue|scss)$/.test(entry)) continue
			const file = `${dir}/${entry}`
			if (rawColor.test(readFileSync(resolve(root, file), 'utf8'))) violations.push(file)
		}
	}
	expect(violations).toEqual([])
})
