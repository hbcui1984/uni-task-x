const OBJECT = 'task-read-co'
const PROJECTS = 'opendb-projects'
const TASKS = 'opendb-task'
const GROUPS = 'task-group'
const COMMENTS = 'task-comments'
const USERS = 'uni-id-users'
const UID = 'read-test-member'
const PROJECT = 'read-test-project'
const TASK = 'read-test-task'
const GROUP = 'read-test-group'
/** 获取名为 name 的集合测试替身。 */
const collection = name => uniCloudTest.db.collection(name)

/** 提取集合 name 的聚合调用并还原测试替身包装的操作符，便于比较查询阶段。 */
function stagesOf(name) {
	// stages 是每次聚合调用记录的阶段列表。序列化回调按属性名 key 和属性值 value 还原命令。
	return collection(name).aggregate.mock.calls.map(([{ stages }]) => JSON.parse(JSON.stringify(stages, (key, value) => {
		// HBuilderX mock 对部分数组参数多包一层，未序列化的聚合操作符则以代理对象记录。
		if (key === 'pipeline' && value?.op === 'toJSON' && value.operands[0]?.op === 'done') {
			const pipeline = []
			// 从最后一阶段沿代理链回溯，按正序重建嵌套管道。
			for (let stage = value.operands[0].operands[0]; stage.op !== 'aggregate.pipeline'; stage = stage.operands[0]) {
				pipeline.unshift({ [stage.op]: stage.operands[1] })
			}
			return pipeline
		}
		// 查询表达式和聚合操作符按各自的形状还原，以便直接对比断言。
		if (value?.op === 'toJSON' && value.operands[0]?.op === 'expr') {
			return { $expr: value.operands[0].operands[0] }
		}
		if (value?.op === 'toJSON' && value.operands[0]?.op?.startsWith('aggregate.')) {
			const { op, operands } = value.operands[0]
			return { [`$${op.slice('aggregate.'.length)}`]: operands.length === 1 ? operands[0] : operands }
		}
		// 去掉测试替身给集合条件额外包的一层数组。
		if (['$in', '$and'].includes(key) && Array.isArray(value) && value.length === 1 && Array.isArray(value[0])) {
			return value[0]
		}
		return value
	})))
}

/** 通过离线认证签发令牌，并创建使用该令牌的任务读取客户端。 */
async function login() {
	const users = collection(USERS)
	users.get.mockImplementation(({ doc }) => ({ data: doc === UID ? [{ _id: UID, role: ['admin'] }] : [] }))
	users.add.mockResolvedValue({ id: UID })
	users.update.mockResolvedValue({ updated: 1 })
	collection('uni-id-log').add.mockResolvedValue({ id: 'read-auth-log' })
	const response = await uniCloudTest.triggerHttp('uni-id-co', {
		path: '/registerAdmin', method: 'POST', headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			clientInfo: { appId: '__UNI__7E10DA8', uniPlatform: 'web', platform: 'web', locale: 'zh-Hans' },
			params: { username: 'read_fixture', password: 'MockReadFixture123!' }
		})
	})
	expect(response).toMatchObject({ errCode: 0, newToken: { token: expect.any(String) } })
	users.get.mockImplementation(({ doc }) => ({ data: doc === UID ? [{ _id: UID, role: ['admin'], token: [response.newToken.token] }] : [] }))
	return uniCloudTest.importObject(OBJECT, { token: response.newToken.token })
}

/** 断言聚合阶段 stages 依次关联真实项目、校验标量引用并限制当前用户成员关系。 */
function expectScope(stages) {
	expect(stages).toEqual([
		{ lookup: { from: PROJECTS, localField: 'project_id', foreignField: '_id', as: 'read_project' } },
		{ unwind: '$read_project' },
		{ match: { $expr: { $eq: ['$project_id', '$read_project._id'] } } },
		{ match: { $or: [
			{ 'read_project.managers': { $all: [UID] } }, { 'read_project.members': { $all: [UID] } }
		] } }
	])
}

/** 断言单项目权限探测同时包含项目 ID 和当前用户成员条件。 */
function expectSingleProjectCheck() {
	expect(collection(PROJECTS).get).toHaveBeenCalledWith(expect.objectContaining({
		limit: 1,
		where: expect.objectContaining({ $and: [
			{ _id: PROJECT }, { $or: [{ managers: { $all: [UID] } }, { members: { $all: [UID] } }] }
		] })
	}))
}

test('无 token 与无效 token 不能读取任何业务集合', async () => {
	const anonymous = uniCloudTest.importObject(OBJECT)
	const invalid = uniCloudTest.importObject(OBJECT, { token: 'invalid-read-token' })
	expect(await anonymous.queryTasks({ projectId: PROJECT }).catch(error => error)).toMatchObject({ errCode: 'TOKEN_INVALID' })
	expect(await invalid.getComments(TASK).catch(error => error)).toMatchObject({ errCode: 'uni-id-check-token-failed' })
	expect(collection(PROJECTS).get).not.toHaveBeenCalled()
	// 逐个确认受保护的业务集合没有执行聚合。
	for (const name of [TASKS, GROUPS, COMMENTS]) expect(collection(name).aggregate).not.toHaveBeenCalled()
})

// 注册任务、分组、子任务计数和评论的鉴权与投影用例。
describe('任务只读接口', () => {
	let client
	// 为每个用例创建独立的已认证客户端。
	beforeEach(async () => {
		client = await login()
	})

	test('跨项目分页与总数共用真实项目成员范围，mine 使用 token UID', async () => {
		const task = { _id: TASK, project_id: PROJECT, assignee: UID, group_id: GROUP }
		// 根据查询阶段 stages 是否包含分组，返回模拟总数或任务行。
		collection(TASKS).aggregate.mockImplementation(({ stages }) => ({ data: stages.some(stage => stage.group) ? [{ total: 142 }] : [task] }))
		expect(await client.queryTasks({
			ids: [TASK, TASK], mine: true, assignee: 'another-user', uid: 'forged',
			sort: 'deadline', offset: 100, limit: 1, includeTotal: true
		})).toEqual({ errCode: 0, data: [task], total: 142 })
		const [list, count] = stagesOf(TASKS)
		expect(list[0]).toEqual({ match: { _id: { $in: [TASK] }, assignee: UID } })
		expectScope(list.slice(1, 5))
		expect(count.slice(0, 5)).toEqual(list.slice(0, 5))
		expect(list.slice(5, 8)).toEqual([{ sort: { deadline: 1, _id: 1 } }, { skip: 100 }, { limit: 1 }])
		expect(count.slice(5)).toEqual([{ group: { _id: null, total: { $sum: 1 } } }, { limit: 1 }])
		expect(collection(PROJECTS).get).not.toHaveBeenCalled()
	})

	test('指定项目时即使账号有全局管理员角色，非成员也不能读任务、分组或子任务数', async () => {
		collection(PROJECTS).get.mockResolvedValue({ data: [] })
		// 为涉及的两类集合统一模拟成员过滤后的空结果。
		for (const name of [TASKS, GROUPS]) collection(name).aggregate.mockResolvedValue({ data: [] })
		expect(await client.queryTasks({ projectId: PROJECT, ids: [TASK], includeTotal: true })).toEqual({ errCode: 0, data: [], total: 0 })
		expect(await client.queryGroups({ projectId: PROJECT })).toEqual({ errCode: 0, data: [] })
		expect(await client.countTaskChildren({ projectId: PROJECT, parentIds: [TASK] })).toEqual({ errCode: 0, data: [] })
		expectSingleProjectCheck()
		// 检查两类集合的每条聚合都先限定单个项目，再应用成员鉴权。
		for (const name of [TASKS, GROUPS]) {
			for (const stages of stagesOf(name)) {
				const start = stages.findIndex(stage => stage.lookup?.from === PROJECTS)
				expect(stages[start - 1]).toEqual({ match: { project_id: PROJECT } })
				expectScope(stages.slice(start, start + 4))
			}
		}
	})

	test('单项目读取强制项目等值匹配并限制任务、附件及关联用户投影', async () => {
		collection(TASKS).aggregate.mockResolvedValue({ data: [{
			_id: TASK, project_id: PROJECT, group_id: GROUP, assignee: [{ _id: UID, nickname: '成员' }], completion_uid: []
		}] })
		const result = await client.queryTasks({ projectId: PROJECT, rootsOnly: true, openOnly: true, priority: 0, joinUsers: true })
		expect(result).toEqual({ errCode: 0, data: [{
			_id: TASK, project_id: PROJECT, group_id: GROUP, assignee: [{ _id: UID, nickname: '成员' }], completion_uid: []
		}] })
		const [list] = stagesOf(TASKS)
		expect(list.slice(0, 2)).toEqual([
			{ match: { $and: [{ priority: 0, status: { $ne: 2 } }, { $or: [
				{ parent_id: { $exists: false } }, { parent_id: '' }, { parent_id: null }
			] }] } },
			{ match: { project_id: PROJECT } }
		])
		expectScope(list.slice(2, 6))
		expect(list.slice(6, 9)).toEqual([{ sort: { order: 1, _id: 1 } }, { skip: 0 }, { limit: 100 }])
		expect(list.slice(9, 11)).toEqual(['assignee', 'completion_uid'].map(field => ({
			lookup: { from: USERS, localField: field, foreignField: '_id', as: field }
		})))
		expect(Object.keys(list[11].project).sort()).toEqual([
			'_id', 'assignee._id', 'assignee.nickname', 'attachments.extname', 'attachments.fileID', 'attachments.name',
			'attachments.path', 'attachments.size', 'attachments.url', 'completion_date', 'completion_uid._id',
			'completion_uid.nickname', 'content', 'create_date', 'deadline', 'group_id', 'order', 'parent_id',
			'priority', 'project_id', 'status', 'title'
		])
	})

	test('保留未关联的负责人和完成人原值，空分组用空字符串，最大页为 1000', async () => {
		collection(TASKS).aggregate.mockResolvedValue({ data: [{ _id: TASK, group_id: null, assignee: UID, completion_uid: null }] })
		expect(await client.queryTasks({ limit: 1001, sort: 'completed', status: 2 })).toEqual({
			errCode: 0, data: [{ _id: TASK, group_id: '', assignee: UID, completion_uid: null }]
		})
		const [list] = stagesOf(TASKS)
		expect(list.slice(5, 8)).toEqual([{ sort: { completion_date: -1, create_date: -1, _id: -1 } }, { skip: 0 }, { limit: 1000 }])
		expect(list[8].project).toMatchObject({ assignee: 1, completion_uid: 1 })
	})

	test('分组归档筛选兼容旧数据，任务计数同时匹配分组 ID 与项目 ID', async () => {
		collection(GROUPS).aggregate.mockResolvedValueOnce({ data: [] })
			.mockResolvedValueOnce({ data: [{ _id: GROUP, project_id: PROJECT, name: '归档分组', taskCount: 143 }] })
		expect(await client.queryGroups({ ids: [GROUP], archived: false })).toEqual({ errCode: 0, data: [] })
		expect(await client.queryGroups({ archived: true, includeTaskCounts: true })).toEqual({
			errCode: 0, data: [{ _id: GROUP, project_id: PROJECT, name: '归档分组', taskCount: 143 }]
		})
		const [active, archived] = stagesOf(GROUPS)
		expect(active[0]).toEqual({ match: { _id: { $in: [GROUP] }, archived: { $ne: true } } })
		expect(archived[0]).toEqual({ match: { archived: true } })
		expectScope(active.slice(1, 5))
		expectScope(archived.slice(1, 5))
		expect(active.slice(5, 7)).toEqual([{ sort: { order: 1, _id: 1 } }, { limit: 100 }])
		expect(archived.slice(5, 7)).toEqual([{ sort: { archived_date: -1, _id: -1 } }, { limit: 100 }])
		const countLookup = archived[7].lookup
		expect(countLookup).toMatchObject({ from: TASKS, let: { groupId: '$_id', projectId: '$project_id' } })
		const [match, group] = countLookup.pipeline
		expect(match).toEqual({ match: { $expr: { $and: [
			{ $eq: ['$group_id', '$$groupId'] }, { $eq: ['$project_id', '$$projectId'] }
		] } } })
		expect(group.$group ?? group.group).toEqual({ _id: null, total: { $sum: 1 } })
		expect(Object.keys(active[7].project).sort()).toEqual(['_id', 'archived', 'archived_date', 'create_date', 'name', 'order', 'project_id'])
		expect(archived[8].project.taskCount).toEqual({ $ifNull: [{ $arrayElemAt: ['$read_count.total', 0] }, 0] })
	})

	test('子任务在项目内分组计数，超过默认回包条数的父任务集合分批处理', async () => {
		const parentIds = [TASK, ...Array.from({ length: 300 }, (_, index) => `parent-${index}`)]
		collection(PROJECTS).get.mockResolvedValue({ data: [{ _id: PROJECT }] })
		collection(TASKS).aggregate.mockResolvedValueOnce({ data: [{ parent_id: TASK, status: 2, total: 138 }] })
			.mockResolvedValueOnce({ data: [{ parent_id: 'parent-299', status: 0, total: 111 }] })
		expect(await client.countTaskChildren({ projectId: PROJECT, parentIds })).toEqual({ errCode: 0, data: [
			{ parent_id: TASK, status: 2, total: 138 }, { parent_id: 'parent-299', status: 0, total: 111 }
		] })
		const stages = stagesOf(TASKS)
		expect(stages).toHaveLength(2)
		// 逐批校验父任务范围、同项目约束和按状态计算的返回上限。
		for (const [index, query] of stages.entries()) {
			const batch = parentIds.slice(index * 300, (index + 1) * 300)
			expect(query.slice(0, 2)).toEqual([{ match: { parent_id: { $in: batch } } }, { match: { project_id: PROJECT } }])
			expectScope(query.slice(2, 6))
			expect(query[6]).toEqual({ match: { $expr: { $in: ['$parent_id', { $literal: batch }] } } })
			expect(query[7].group).toMatchObject({ _id: { parent_id: '$parent_id' }, total: { $sum: 1 } })
			expect(query[8]).toEqual({ lookup: { from: TASKS, localField: '_id.parent_id', foreignField: '_id', as: 'read_parent' } })
			expect(query[10]).toEqual({ match: { $expr: { $eq: ['$read_parent.project_id', { $literal: PROJECT }] } } })
			expect(query[12]).toEqual({ limit: batch.length * 3 })
		}
	})

	test('评论聚合在分页前校验所属任务和项目，再投影评论和作者的公开字段', async () => {
		const comment = { _id: 'comment', task_id: TASK, content: '评论', create_date: 123, user_id: [{ _id: UID, nickname: '成员' }] }
		collection(COMMENTS).aggregate.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ data: [comment] })
		expect(await client.getComments('unknown-task')).toEqual({ errCode: 0, data: [] })
		expect(await client.getComments(TASK)).toEqual({ errCode: 0, data: [comment] })
		expect(collection(TASKS).aggregate).not.toHaveBeenCalled()
		const [missing, query] = stagesOf(COMMENTS)
		expect(missing).toEqual([{ match: { task_id: 'unknown-task' } }, ...query.slice(1)])
		expect(query).toEqual([
			{ match: { task_id: TASK } },
			{ lookup: { from: TASKS, localField: 'task_id', foreignField: '_id', as: 'read_task' } },
			{ unwind: '$read_task' },
			{ match: { $expr: { $eq: ['$task_id', '$read_task._id'] } } },
			{ lookup: { from: PROJECTS, localField: 'read_task.project_id', foreignField: '_id', as: 'read_project' } },
			{ unwind: '$read_project' },
			{ match: { $expr: { $eq: ['$read_task.project_id', '$read_project._id'] } } },
			{ match: { $or: [{ 'read_project.managers': { $all: [UID] } }, { 'read_project.members': { $all: [UID] } }] } },
			{ addFields: { create_date: { $ifNull: ['$create_date', '$create_time'] } } },
			{ lookup: { from: USERS, localField: 'user_id', foreignField: '_id', as: 'user_id' } },
			{ match: { 'user_id.status': { $ne: 4 } } },
			{ sort: { create_date: 1, _id: 1 } }, { skip: 0 }, { limit: 1000 },
			{ project: { _id: 1, task_id: 1, content: 1, 'user_id._id': 1, 'user_id.nickname': 1, create_date: 1 } }
		])
	})

	test('空集合与冲突筛选不放宽范围，非法参数不进入数据库', async () => {
		expect(await client.queryTasks({ ids: [], includeTotal: true })).toEqual({ errCode: 0, data: [], total: 0 })
		expect(await client.queryTasks({ status: 2, openOnly: true })).toEqual({ errCode: 0, data: [] })
		expect(await client.queryTasks({ parentIds: [{ $ne: '' }] })).toMatchObject({ errCode: 'PARAM_ERROR' })
		expect(await client.queryTasks({ assignee: { $ne: '' } })).toMatchObject({ errCode: 'PARAM_ERROR' })
		expect(await client.queryTasks({ sort: '__proto__' })).toMatchObject({ errCode: 'PARAM_ERROR' })
		expect(await client.queryTasks({ offset: -1 })).toMatchObject({ errCode: 'PARAM_ERROR' })
		expect(await client.queryGroups({ ids: Array(1001).fill(GROUP) })).toMatchObject({ errCode: 'PARAM_ERROR' })
		expect(await client.countTaskChildren({ parentIds: [TASK] })).toMatchObject({ errCode: 'PARAM_ERROR' })
		expect(await client.getComments({ $ne: '' })).toMatchObject({ errCode: 'PARAM_ERROR' })
		expect(collection(PROJECTS).get).not.toHaveBeenCalled()
		// 所有非法输入都应在进入业务集合之前拦截。
		for (const name of [TASKS, GROUPS, COMMENTS]) expect(collection(name).aggregate).not.toHaveBeenCalled()
	})

	test('数据库异常只返回业务错误，裁剪底层异常信息', async () => {
		collection(TASKS).aggregate.mockRejectedValue(new Error('private database diagnostic'))
		expect(await client.queryTasks()).toEqual({ errCode: 'QUERY_FAILED', errMsg: '读取任务失败' })
	})
})
