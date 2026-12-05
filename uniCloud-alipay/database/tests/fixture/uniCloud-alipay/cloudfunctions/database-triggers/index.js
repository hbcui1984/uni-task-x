// 仅供独立的 uniCloudTest 工作区调用，使用 mock 数据库，不注册业务云函数。
const path = require('node:path')
const workspace = path.resolve(__dirname, '../../../../../../..')

const loadTrigger = {
	tasks: () => require('../../../../../opendb-task.schema.ext.js').trigger,
	comments: () => require('../../../../../task-comments.schema.ext.js').trigger,
	groups: () => require('../../../../../task-group.schema.ext.js').trigger,
	projects: () => require('../../../../../opendb-projects.schema.ext.js').trigger,
	logs: () => require('../../../../../opendb-task-logs.schema.ext.js').trigger
}

async function runWithLocalJql({ name, operation, where, action, data, field }, uid, role) {
	const originalWorkspace = process.env.WORKSPACE_FOLDER
	const originalSpaces = process.env.UNICLOUD_SPACE_LIST
	const originalUseCloudSchema = process.env.USE_CLOUD_SCHEMA
	process.env.WORKSPACE_FOLDER = workspace
	process.env.USE_CLOUD_SCHEMA = 'false'
	process.env.UNICLOUD_SPACE_LIST = JSON.stringify(JSON.parse(originalSpaces).map(space => ({ ...space, workspaceFolder: workspace })))
	try {
		const jqlExtension = path.join(process.env.UNICLOUD_TEST_RUNTIME, 'internal-functions/common/uni-cloud-jql')
		require(jqlExtension).init()
		const db = uniCloud.databaseForJQL()
		db.setUser({ uid, role })
		if (operation === 'commentsWithAuthor') {
			const comments = db.collection('task-comments').where({ task_id: 'task-a' }).orderBy('create_date').getTemp()
			const users = db.collection('uni-id-users').field('_id,nickname').getTemp()
			return await db.collection(comments, users).get()
		}
		let query = (action ? db.action(action) : db).collection(name)
		if (operation === 'add') return await query.add(data)
		if (typeof where === 'string') query = query.doc(where)
		else if (where) query = query.where(where)
		if (field) query = query.field(field)
		switch (operation) {
			case 'get': return await query.get()
			case 'getCount': return await query.get({ getCount: true })
			case 'count': return await query.count()
			case 'update': return await query.update(data)
			case 'remove': return await query.remove()
			default: throw new Error('未知测试操作')
		}
	} finally {
		process.env.WORKSPACE_FOLDER = originalWorkspace
		process.env.UNICLOUD_SPACE_LIST = originalSpaces
		if (originalUseCloudSchema === undefined) delete process.env.USE_CLOUD_SCHEMA
		else process.env.USE_CLOUD_SCHEMA = originalUseCloudSchema
	}
}

exports.main = async ({ collection, hook, params, interleave, jql, uid, role = [] }) => {
	if (process.env.UNICLOUD_TEST_MODE !== 'unittest') throw new Error('仅支持离线 uniCloudTest 单元测试')
	// 触发器由原项目提供，按其 database/package.json 解析公共模块。
	const debug = global.uniCloudDebug
	const originalRealWorkspace = debug.realWorkspace
	debug.realWorkspace = workspace
	try {
		if (jql) return { ok: true, result: await runWithLocalJql(jql, uid, role) }
		const trigger = loadTrigger[collection]()
		if (interleave) {
			// 单次 mock 调用内交错两个请求的钩子，避免全局模拟器并行。
			const first = { ...params, triggerContext: {} }
			const second = { ...interleave, triggerContext: {} }
			await trigger.beforeUpdate(first)
			await trigger.beforeUpdate(second)
			await trigger.afterUpdate(first)
			await trigger.afterUpdate(second)
		} else {
			const args = { triggerContext: {}, ...params }
			if (collection === 'projects' && hook === 'beforeUpdate' && params.nativeWhere) {
				const sdk = path.join(process.env.UNICLOUD_TEST_RUNTIME, 'alipay/@dcloudio/serverless/lib/alipay/uni-cloud.js')
				const AlipayCloud = require(sdk)
				const cmd = new AlipayCloud({ envId: 'offline-fixture', context: {} }).database().command
				const { _id, managers } = params.nativeWhere
				args.where = cmd.and([{ _id: cmd.eq(_id) }, { managers: cmd.eq(managers) }])
			}
			await trigger[hook](args)
		}
		return { ok: true, params }
	} catch (error) {
		return { ok: false, message: error.errMsg || error.message }
	} finally {
		debug.realWorkspace = originalRealWorkspace
	}
}
