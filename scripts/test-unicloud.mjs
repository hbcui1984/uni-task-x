import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const macCli = [
	'/Applications/HBuilderX-Alpha.app/Contents/MacOS/cli',
	'/Applications/HBuilderX.app/Contents/MacOS/cli'
].find(file => existsSync(file))
const cli = process.env.HBUILDERX_CLI_PATH || macCli || (process.platform === 'win32' ? 'cli.exe' : 'cli')

const suites = [
	{ name: 'uniCloud 云对象', project: root, args: [] },
	{
		name: 'JQL 数据库规则与触发器',
		project: join(root, 'uniCloud-alipay/database/tests/fixture'),
		args: ['--function-name', 'database-triggers']
	}
]

// 依次在各自项目目录运行云对象和数据库夹具套件，任一失败就终止。
for (const { name, project, args } of suites) {
	const result = spawnSync(cli, [
		'unicloud', 'cloud-function', 'test', '--project', project, '--provider', 'alipay',
		'--mode', 'unittest', '--protocol-version', '1', '--request-id', randomUUID(), '--json', ...args
	], { cwd: root, encoding: 'utf8' })
	// CLI 无法启动时，提供安装要求及路径覆盖方式。
	if (result.error) {
		console.error(`${name}无法启动。请安装带 uniCloud 测试功能的 HBuilderX 5.34+，并通过 HBUILDERX_CLI_PATH 指定 CLI。`)
		console.error(result.error.message)
		process.exit(1)
	}

	// 将标准输出中的每行 line 解析为事件，忽略混入的普通日志和空行。
	const events = result.stdout.split('\n').flatMap(line => {
		try {
			return [JSON.parse(line)]
		} catch {
			return []
		}
	})
	const report = events.findLast(event => event.type === 'result')
	const summary = events.findLast(event => /^\s*Tests\s+[1-9]\d* passed\b/.test(event.message || ''))
	// 同时检查进程和协议退出码，并要求有通过用例，避免把空跑当作成功。
	if (result.status !== 0 || report?.data?.exitCode !== 0 || !summary) {
		console.error(`${name}未通过或未实际执行。`)
		process.stderr.write(result.stdout)
		process.stderr.write(result.stderr)
		process.exit(1)
	}
	console.log(`${name}  ${summary.message.trim()}`)
}
