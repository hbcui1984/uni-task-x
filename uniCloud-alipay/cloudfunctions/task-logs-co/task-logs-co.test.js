const OBJECT = 'task-logs-co'
const PROJECTS = 'opendb-projects'
const TASKS = 'opendb-task'
const LOGS = 'opendb-task-logs'
const UID = 'logs-test-member'
const PROJECT = 'logs-test-project'
const TASK = 'logs-test-task'
/** 获取名为 name 的集合测试替身。 */
const collection = name => uniCloudTest.db.collection(name)

/** 为测试账号签发离线令牌并导入已认证的任务日志云对象。 */
async function login() {
	const users = collection('uni-id-users')
	users.get.mockImplementation(({ doc }) => ({ data: doc === UID ? [{ _id: UID, role: ['admin'] }] : [] }))
	users.add.mockResolvedValue({ id: UID })
	users.update.mockResolvedValue({ updated: 1 })
	collection('uni-id-log').add.mockResolvedValue({ id: 'logs-test-auth-log' })
	const result = await uniCloudTest.triggerHttp('uni-id-co', {
		path: '/registerAdmin', method: 'POST', headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			clientInfo: { appId: '__UNI__7E10DA8', uniPlatform: 'web', platform: 'web', locale: 'zh-Hans' },
			params: { username: 'logs_fixture', password: 'MockLogsFixture123!' }
		})
	})
	expect(result).toMatchObject({ errCode: 0, newToken: { token: expect.any(String) } })
	users.get.mockImplementation(({ doc }) => ({ data: doc === UID ? [{ _id: UID, role: ['admin'], token: [result.newToken.token] }] : [] }))
	return uniCloudTest.importObject(OBJECT, { token: result.newToken.token })
}

/** 配置日志聚合测试替身，rows 是分页样例，total 是不受分页限制的总数。 */
function mockLogQueries(rows = [], total = 0) {
	const query = collection(LOGS).aggregate
	// 根据传入的聚合阶段 stages 是否包含分组区分计数和分页请求。
	query.mockImplementation(({ stages }) => ({ data: stages.some(stage => stage.group) ? [{ total }] : rows }))
	return query
}

/** 从聚合测试替身 query 的调用记录提取序列化后的阶段列表。 */
function queryStages(query) {
	return query.mock.calls.map(([{ stages }]) => JSON.parse(JSON.stringify(stages)))
}

/** 检查聚合阶段 stages 是否按真实项目及当前用户角色限制日志访问。 */
function expectProjectScope(stages) {
	expect(stages[1]).toEqual({ lookup: { from: PROJECTS, localField: 'project_id', foreignField: '_id', as: 'log_project' } })
	expect(stages[2]).toEqual({ unwind: '$log_project' })
	expect(stages[3]).toMatchObject({ match: { $expr: { $eq: ['$project_id', '$log_project._id'] } } })
	expect(stages[4]).toMatchObject({ match: { $or: [
		{ 'log_project.managers': { $all: [UID] } }, { 'log_project.members': { $all: [UID] } }
	] } })
}

test('未登录和无效凭据都在查询日志前被拒绝', async () => {
	const anonymous = uniCloudTest.importObject(OBJECT)
	const invalid = uniCloudTest.importObject(OBJECT, { token: 'logs-test-invalid-token' })
	expect(await anonymous.getAllLogs().catch(error => error)).toMatchObject({ errCode: 'TOKEN_INVALID' })
	expect(await invalid.getTaskLogs({ task_id: TASK }).catch(error => error)).toMatchObject({ errCode: 'uni-id-check-token-failed' })
	expect(collection(TASKS).get).not.toHaveBeenCalled()
	expect(collection(PROJECTS).get).not.toHaveBeenCalled()
	expect(collection(LOGS).aggregate).not.toHaveBeenCalled()
})

// 注册全局动态与任务详情动态的鉴权及分页用例。
describe('任务日志读取权限', () => {
	let client
	// 默认模拟任务存在且用户属于该项目，权限异常用例再覆盖查询结果。
	beforeEach(async () => {
		client = await login()
		collection(PROJECTS).get.mockResolvedValue({ data: [{ _id: PROJECT }] })
		collection(TASKS).get.mockResolvedValue({ data: [{ project_id: PROJECT }] })
	})

	test('动态分页和总数共用项目鉴权，项目存在性探测不限制日志范围', async () => {
		const row = { _id: 'log-21', project_id: 'another-member-project', project_name: '归档项目', user_nickname: '成员' }
		const query = mockLogQueries([row], 132)
		expect(await client.getAllLogs({ user_id: 'logs-test-author', page: 2, page_size: 20 })).toEqual({
			code: 0, data: { list: [row], total: 132, has_projects: true }
		})
		const [list, count] = queryStages(query)
		expect(list.slice(0, 5)).toEqual(count.slice(0, 5))
		expect(list[0]).toEqual({ match: { user_id: 'logs-test-author' } })
		expectProjectScope(list)
		expect(list.slice(5, 8)).toEqual([{ sort: { create_time: -1, _id: -1 } }, { skip: 20 }, { limit: 20 }])
		expect(Object.keys(list.at(-1).project).sort()).toEqual([
			'_id', 'action_detail', 'action_type', 'create_time', 'project_id', 'project_name', 'task_id', 'user_nickname'
		])
		expect(list.at(-1).project.action_detail.operands[0].operands[0]).toMatchObject({
			then: '已注销用户发表了评论', else: '$action_detail'
		})
		expect(collection(PROJECTS).get).toHaveBeenCalledWith(expect.objectContaining({ limit: 1 }))
	})

	test('有项目但无日志时保留筛选入口，并支持同时按项目和作者过滤', async () => {
		const query = mockLogQueries()
		expect(await client.getAllLogs({ project_id: PROJECT, user_id: UID })).toEqual({
			code: 0, data: { list: [], total: 0, has_projects: true }
		})
		// 列表与总数的每次聚合都必须同时按项目和作者过滤。
		for (const [{ stages }] of query.mock.calls) {
			expect(stages[0]).toEqual({ match: { project_id: PROJECT, user_id: UID } })
		}
	})

	test('无项目和指定无权项目时均不读取日志', async () => {
		collection(PROJECTS).get.mockResolvedValue({ data: [] })
		expect(await client.getAllLogs()).toEqual({ code: 0, data: { list: [], total: 0, has_projects: false } })
		expect(await client.getAllLogs({ project_id: PROJECT })).toMatchObject({ code: 403 })
		expect(collection(LOGS).aggregate).not.toHaveBeenCalled()
	})

	test('详情使用任务实际项目，自己、新父链和同项目现存直接子任务共用分页和计数', async () => {
		const rows = ['own', 'deleted-child', 'legacy-child'].map(_id => ({ _id, project_id: PROJECT, user_nickname: '成员' }))
		const query = mockLogQueries(rows, 3)
		expect(await client.getTaskLogs({ task_id: TASK, project_id: 'ignored-project' })).toEqual({
			code: 0, data: { list: rows, total: 3 }
		})
		expect(collection(TASKS).get).toHaveBeenCalledWith(expect.objectContaining({ doc: TASK }))
		const [list, count] = queryStages(query)
		expect(list.slice(0, 8)).toEqual(count.slice(0, 8))
		expect(list[0]).toEqual({ match: { project_id: PROJECT } })
		expectProjectScope(list)
		expect(list[5]).toEqual({ lookup: { from: TASKS, localField: 'task_id', foreignField: '_id', as: 'log_task' } })
		const target = { $literal: TASK }
		// 本地 mock 将聚合布尔操作符的数组实参再包装一层。
		const branches = list[7].match.$expr.$or.flat(1)
		const legacyBranch = branches[2].$and.flat(1)
		expect(branches.slice(0, 2)).toEqual([
			{ $eq: ['$task_id', target] },
			{ $eq: ['$parent_task_id', target] }
		])
		expect(branches).toHaveLength(3)
		expect(legacyBranch).toEqual([
			{ $eq: [{ $ifNull: ['$parent_task_id', ''] }, ''] },
			{ $eq: ['$task_id', '$log_task._id'] },
			{ $eq: ['$log_task.parent_id', target] },
			{ $eq: ['$log_task.project_id', '$project_id'] }
		])
	})

	test('非项目成员和任务不存在得到相同拒绝，日志集合未被读取', async () => {
		collection(PROJECTS).get.mockResolvedValue({ data: [] })
		const denied = await client.getTaskLogs({ task_id: TASK })
		collection(TASKS).get.mockResolvedValue({ data: [] })
		expect(denied).toMatchObject({ code: 403 })
		expect(await client.getTaskLogs({ task_id: TASK })).toEqual(denied)
		expect(collection(LOGS).aggregate).not.toHaveBeenCalled()
	})

	test('拒绝非法过滤和分页参数，并限制有效分页的大小', async () => {
		expect(await client.getAllLogs({ user_id: { invalid: true } })).toMatchObject({ code: -1 })
		expect(await client.getTaskLogs({ task_id: TASK, page: -1 })).toMatchObject({ code: -1 })
		expect(await client.getTaskLogs({ task_id: TASK, page: Number.MAX_SAFE_INTEGER })).toMatchObject({ code: -1 })
		expect(collection(TASKS).get).not.toHaveBeenCalled()
		expect(collection(LOGS).aggregate).not.toHaveBeenCalled()
		const query = mockLogQueries()
		expect(await client.getAllLogs({ page: '2', page_size: 1001 })).toMatchObject({ code: 0 })
		expect(query.mock.calls[0][0].stages).toEqual(expect.arrayContaining([{ skip: 1000 }, { limit: 1000 }]))
	})

	test('查询失败时客户端收不到数据库异常明细', async () => {
		collection(LOGS).aggregate.mockRejectedValue(new Error('mock db diagnostic'))
		expect(await client.getTaskLogs({ task_id: TASK })).toEqual({ code: -1, message: '获取任务日志失败' })
	})

	test('登录用户没有通用日志写入方法', async () => {
		// 在同一条 Promise 链捕获方法缺失或异步拒绝，随后确认没有写入日志集合。
		const result = await Promise.resolve().then(() => client.addLog({
			task_id: TASK, project_id: PROJECT, action_type: 'update', action_detail: '测试操作'
		})).catch(error => error)
		expect(result.code).not.toBe(0)
		expect(collection(LOGS).add).not.toHaveBeenCalled()
	})
})
