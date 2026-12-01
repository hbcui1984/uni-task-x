import { readFileSync } from 'node:fs'
import { parse, printParseErrorCode } from 'jsonc-parser'
import { expect, it } from 'vitest'

it.each(['pages.json', 'manifest.json'])('%s 在条件编译前可按 JSONC 解析', file => {
	const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
	const errors = []
	parse(source, errors)
	expect(errors.map(({ error, offset }) => ({
		line: source.slice(0, offset).split('\n').length,
		error: printParseErrorCode(error)
	}))).toEqual([])
})
