import { readFileSync } from 'node:fs'
import { parse, printParseErrorCode } from 'jsonc-parser'
import { expect, it } from 'vitest'

// 对每个配置文件 file 检查原始 JSONC，确保条件编译前的语法合法。
it.each(['pages.json', 'manifest.json'])('%s 在条件编译前可按 JSONC 解析', file => {
	const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
	const errors = []
	parse(source, errors)
	// 将解析错误码 error 和字符偏移 offset 转成便于定位的错误名和行号。
	expect(errors.map(({ error, offset }) => ({
		line: source.slice(0, offset).split('\n').length,
		error: printParseErrorCode(error)
	}))).toEqual([])
})
