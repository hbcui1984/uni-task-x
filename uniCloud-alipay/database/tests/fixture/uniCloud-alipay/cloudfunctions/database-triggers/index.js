// 仅供独立的 uniCloudTest 工作区调用，使用 mock 数据库，不注册业务云函数。
const path = require('node:path')
const workspace = path.resolve(__dirname, '../../../../../../..')

const loadTrigger = {
	/** 按需加载任务触发器，使用当前测试配置的工作区。 */
	tasks: () => require('../../../../../opendb-task.schema.ext.js').trigger,
	/** 按需加载评论触发器。 */
	comments: () => require('../../../../../task-comments.schema.ext.js').trigger,
	/** 按需加载任务分组触发器。 */
	groups: () => require('../../../../../task-group.schema.ext.js').trigger,
	/** 按需加载项目触发器。 */
	projects: () => require('../../../../../opendb-projects.schema.ext.js').trigger,
	/** 按需加载任务动态触发器。 */
	logs: () => require('../../../../../opendb-task-logs.schema.ext.js').trigger
}

/**
 * 在原项目的本地 Schema 上以指定身份运行一条测试查询。
 * name 是集合名，operation 是操作名，where 是文档 ID 或过滤表达式，action 是可选动作名。
 * data 是写入数据，field 是返回字段，uid 和 role 分别是模拟用户及角色列表。
 */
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
		// 评论联表用例需要特殊构造两个临时表，以验证触发器在关联查询中也生效。
		if (operation === 'commentsWithAuthor') {
			const comments = db.collection('task-comments').where({ task_id: 'task-a' }).orderBy('create_date').getTemp()
			const users = db.collection('uni-id-users').field('_id,nickname').getTemp()
			return await db.collection(comments, users).get()
		}
		let query = (action ? db.action(action) : db).collection(name)
		if (operation === 'add') return await query.add(data)
		// 字符串条件表示文档 ID，其他有值的条件按过滤对象处理。
		if (typeof where === 'string') query = query.doc(where)
		else if (where) query = query.where(where)
		if (field) query = query.field(field)
		// 将用例操作映射为真实的 JQL 方法，未知操作视为测试配置错误。
		switch (operation) {
			case 'get': return await query.get()
			case 'getCount': return await query.get({ getCount: true })
			case 'count': return await query.count()
			case 'update': return await query.update(data)
			case 'remove': return await query.remove()
			default: throw new Error('未知测试操作')
		}
	} finally {
		// 恢复进程级配置，防止当前用例的本地 Schema 设置影响其他测试。
		process.env.WORKSPACE_FOLDER = originalWorkspace
		process.env.UNICLOUD_SPACE_LIST = originalSpaces
		if (originalUseCloudSchema === undefined) delete process.env.USE_CLOUD_SCHEMA
		else process.env.USE_CLOUD_SCHEMA = originalUseCloudSchema
	}
}

/**
 * 在离线测试中执行触发器或本地 JQL，并返回可断言的结果。
 * collection 和 hook 指定触发器及钩子，params 提供钩子参数，interleave 提供可选的第二个请求。
 * jql 提供可选的真实查询描述，uid 和 role 是该查询使用的模拟身份和角色列表。
 */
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
			// 需要真实数据库命令结构的项目用例，通过离线 SDK 构造两个等值条件。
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
