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

it('projects the same variable names for every palette and keeps status colors independent', () => {
	const defaults = themeVariables(themes.default)
	for (const theme of Object.values(themes)) {
		const variables = themeVariables(theme)
		expect(Object.keys(variables)).toEqual(Object.keys(defaults))
		expect(variables['--color-primary']).toBe(theme.primary)
		for (const name of Object.keys(fixedColorVariables)) expect(variables).not.toHaveProperty(name)
	}
})

it('uses tokens for shared colors in business views', () => {
	const colors = ['textPrimary', 'textSecondary', 'textTertiary', 'textMuted', 'bgPage', 'border', 'borderSubtle', 'danger', 'authBorder', 'authText']
	const rawColor = new RegExp(`(?:${colors.map(name => uiColors[name]).join('|')})(?![\\da-f])`, 'i')
	const violations = []
	for (const dir of ['pages', 'components', 'windows', 'uni_modules/uni-id-pages-x']) {
		for (const entry of readdirSync(resolve(root, dir), { recursive: true })) {
			if (!/\.(uvue|scss)$/.test(entry)) continue
			const file = `${dir}/${entry}`
			if (rawColor.test(readFileSync(resolve(root, file), 'utf8'))) violations.push(file)
		}
	}
	expect(violations).toEqual([])
})
