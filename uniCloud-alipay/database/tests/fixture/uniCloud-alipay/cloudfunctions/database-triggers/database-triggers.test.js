const project = { _id: 'project-a', managers: ['manager-a'], members: ['member-a'] }
const member = { uid: 'member-a' }
const manager = { uid: 'manager-a' }
const task = { _id: 'task-a', project_id: project._id, title: '原任务', status: 0 }
const group = { _id: 'group-a', project_id: project._id }

function collection(name) {
	return uniCloudTest.db.collection(name)
}

function run(collection, hook, params, interleave) {
	return uniCloudTest.callFunction('database-triggers', { collection, hook, params, interleave })
}

function runJql(name, operation, { uid = member.uid, role = [], ...params } = {}) {
	return uniCloudTest.callFunction('database-triggers', { jql: { name, operation, ...params }, uid, role })
}

beforeEach(() => {
	collection('opendb-projects').get.mockResolvedValue({ data: [project] })
	collection('opendb-task').get.mockResolvedValue({ data: [task] })
	collection('task-group').get.mockResolvedValue({ data: [group] })
	collection('task-comments').get.mockResolvedValue({ data: [{ user_id: member.uid, task_id: task._id }] })
	collection('opendb-task-logs').add.mockResolvedValue({ id: 'log-a' })
})

test('创建项目时由服务端设定成员和管理员', async () => {
	const res = await run('projects', 'beforeCreate', { userInfo: member, addDataList: [{ name: '新项目' }] })
	expect(res).toMatchObject({ ok: true, params: { addDataList: [{ managers: [member.uid], members: [], archived: false }] } })
})

test('创建多个任务时逐条校验其项目和父任务', async () => {
	collection('opendb-projects').get.mockImplementation(({ doc }) => ({ data: doc === project._id ? [project] : [] }))
	const res = await run('tasks', 'beforeCreate', { userInfo: member, addDataList: [
		{ title: '任务一', project_id: project._id },
		{ title: '任务二', project_id: 'project-b' }
	] })
	expect(res.ok).toBe(false)
	expect(collection('opendb-projects').get).toHaveBeenCalledWith(expect.objectContaining({ doc: 'project-b' }))
})

test('允许同项目的分组和父任务，拒绝跨项目关联', async () => {
	const params = { userInfo: member, addDataList: [{ title: '子任务', project_id: project._id, group_id: group._id, parent_id: task._id }] }
	expect((await run('tasks', 'beforeCreate', params)).ok).toBe(true)
	collection('task-group').get.mockResolvedValue({ data: [{ ...group, project_id: 'project-b' }] })
	expect(await run('tasks', 'beforeCreate', params)).toMatchObject({ ok: false, message: '关联记录不属于该项目' })
})

test('完成任务时使用请求身份，重新打开时清除完成信息', async () => {
	const params = { userInfo: member, where: { _id: task._id }, updateData: { status: 2 }, triggerContext: {} }
	const complete = await run('tasks', 'beforeUpdate', params)
	expect(complete).toMatchObject({ ok: true, params: { updateData: { status: 2, completion_uid: member.uid } } })
	collection('opendb-task').get.mockResolvedValue({ data: [{ ...task, status: 2 }] })
	const reopen = await run('tasks', 'beforeUpdate', { ...params, updateData: { status: 0, completion_uid: null, completion_date: null } })
	expect(reopen).toMatchObject({ ok: true, params: { updateData: { status: 0, completion_uid: null, completion_date: null } } })
})

test('分组批量更新拒绝存量跨项目关联', async () => {
	collection('opendb-task').get.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ data: [{ project_id: 'project-b' }] })
	const params = { userInfo: member, where: { group_id: group._id }, updateData: { group_id: '' } }
	expect((await run('tasks', 'beforeUpdate', params)).ok).toBe(true)
	expect(await run('tasks', 'beforeUpdate', params)).toMatchObject({ ok: false, message: '分组存在跨项目的任务关联，无法批量更新' })
	expect(collection('opendb-task').get).toHaveBeenCalledWith(expect.objectContaining({ limit: 1, where: expect.objectContaining({ group_id: group._id }) }))
})

test('同一任务两次更新的日志分别使用各自的快照', async () => {
	collection('opendb-task').get.mockResolvedValueOnce({ data: [task] }).mockResolvedValueOnce({ data: [{ ...task, title: '第一次更新' }] })
	const where = { _id: task._id }
	const result = { updated: 1 }
	const res = await run('tasks', null, { userInfo: member, where, result, updateData: { title: '第一次更新' } },
		{ userInfo: manager, where, result, updateData: { title: '第二次更新' } })
	expect(res.ok).toBe(true)
	const log = collection('opendb-task-logs').add
	expect(log).toHaveBeenNthCalledWith(1, expect.objectContaining({ data: expect.objectContaining({ user_id: member.uid, task_name: '原任务' }) }))
	expect(log).toHaveBeenNthCalledWith(2, expect.objectContaining({ data: expect.objectContaining({ user_id: manager.uid, task_name: '第一次更新' }) }))
	for (const [call] of log.mock.calls) expect(call.data).not.toHaveProperty('extra_data')
})

test('已退出项目的原负责人无法删除任务', async () => {
	collection('opendb-task').get.mockResolvedValue({ data: [{ ...task, assignee: 'former-member' }] })
	const params = { userInfo: { uid: 'former-member' }, where: { _id: task._id } }
	expect((await run('tasks', 'beforeDelete', params)).ok).toBe(false)
	expect((await run('tasks', 'beforeDelete', { ...params, userInfo: manager })).ok).toBe(true)
})

test('分组只接受项目成员编辑且归属不可变更', async () => {
	const params = { userInfo: member, where: { _id: group._id }, updateData: { archived: true } }
	expect((await run('groups', 'beforeUpdate', params)).ok).toBe(true)
	expect((await run('groups', 'beforeUpdate', { ...params, updateData: { project_id: 'project-b' } })).ok).toBe(false)
	expect((await run('groups', 'beforeDelete', { ...params, userInfo: { uid: 'outsider' } })).ok).toBe(false)
})

test('编辑评论须同时满足作者和当前项目成员身份', async () => {
	const params = { userInfo: member, where: { _id: 'comment-a' }, updateData: { content: '修改评论' } }
	expect((await run('comments', 'beforeUpdate', params)).ok).toBe(true)
	expect((await run('comments', 'beforeUpdate', { ...params, userInfo: manager })).ok).toBe(false)
	collection('opendb-projects').get.mockResolvedValue({ data: [{ ...project, members: [] }] })
	expect((await run('comments', 'beforeUpdate', params)).ok).toBe(false)
})

test('项目成员名单和任务动态不接受 JQL 写入', async () => {
	expect((await run('projects', 'beforeUpdate', {})).ok).toBe(false)
	for (const hook of ['beforeCreate', 'beforeUpdate', 'beforeDelete']) {
		expect((await run('logs', hook, {})).ok).toBe(false)
	}
})

test('本机 JQL 对按 ID 查询项目执行成员权限检查', async () => {
	const mockGet = collection('opendb-projects').get
	mockGet.mockImplementation(({ limit }) => ({ data: limit === 1 ? [] : [project] }))
	const res = await runJql('opendb-projects', 'get', { where: project._id, field: 'members,managers' })
	expect(res.ok, res.message).toBe(true)
	expect(res.result.data).toEqual([project])
	expect(mockGet).toHaveBeenCalledWith(expect.objectContaining({ limit: 1, where: expect.any(Object) }))
}, 5000)

const privateCollections = ['opendb-task', 'task-group', 'opendb-task-logs', 'task-comments', 'project-invite-rate-limits']
const denied = /权限|permission|请通过任务查询服务|由服务端读取|仅供服务端使用/i

test.each(privateCollections)('本机 JQL 拒绝项目成员及 uni-id admin 直接读取和统计 %s', async name => {
	for (const role of [[], ['admin']]) {
		for (const operation of ['get', 'count', 'getCount']) {
			const res = await runJql(name, operation, { role })
			expect(res, `${name} ${operation} ${role.join()}`).toMatchObject({ ok: false, message: expect.stringMatching(denied) })
		}
	}
	for (const operation of ['get', 'count', 'aggregate']) {
		expect(collection(name)[operation]).not.toHaveBeenCalled()
	}
})

test.each([[], ['admin']].map(role => ({ role })))('本机 JQL 拒绝评论关联作者查询 $role', async ({ role }) => {
	const res = await runJql('task-comments', 'commentsWithAuthor', { role })
	expect(res).toMatchObject({ ok: false, message: expect.stringMatching(denied) })
	for (const name of ['task-comments', 'opendb-task', 'opendb-projects', 'uni-id-users']) {
		expect(collection(name).get).not.toHaveBeenCalled()
		expect(collection(name).aggregate).not.toHaveBeenCalled()
	}
})

test('本机 JQL 允许成员带附件新建任务，保留 0 值并写入动态', async () => {
	const name = 'opendb-task'
	const attachments = [
		{ fileID: 'cloud://fixture-space/notes.txt', url: 'https://storage.example/notes.txt?download=1', name: 'notes.txt', extname: 'txt', path: 'file:///tmp/notes.txt', size: 0 },
		{ fileID: 'https://storage.example/report', url: 'https://storage.example/report', name: 'report', extname: '', path: 'blob:https://app.example/report', size: 10 },
		{ fileID: 'cloud://fixture-space/image.png', url: 'cloud://fixture-space/image.png', name: 'image.png', extname: 'png', path: 'wxfile://tmp/image.png', size: 20 },
		{ fileID: 'cloud://fixture-space/other.txt', url: 'cloud://fixture-space/other.txt' }
	]
	const data = { project_id: project._id, parent_id: task._id, group_id: group._id, title: '新的任务', status: 0, priority: 0, order: 0, attachments }
	const add = collection(name).add
	add.mockResolvedValue({ id: 'task-new' })
	const input = { ...data, attachments: [attachments[0], { ...attachments[1], url: '', extra: true }, attachments[2], { fileID: attachments[3].fileID }] }
	const res = await runJql(name, 'add', { data: input })
	expect(res.ok, res.message).toBe(true)
	expect(add).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining(data) }))
	expect(add.mock.lastCall[0].data.attachments).toEqual(attachments)
	expect(collection('opendb-task-logs').add).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ task_id: 'task-new', action_type: 'create', user_id: member.uid }) }))
})

test('本机 JQL 保留省略附件和显式空数组，允许 100 个初始附件', async () => {
	const name = 'opendb-task'
	const add = collection(name).add
	add.mockResolvedValue({ id: 'task-new' })
	const base = { project_id: project._id, title: '新的任务' }
	// JQL 在触发器之前移除顶层 null，入库形态和省略字段相同。
	for (const data of [base, { ...base, attachments: null }]) {
		const omitted = await runJql(name, 'add', { data })
		expect(omitted.ok, omitted.message).toBe(true)
		expect(add.mock.lastCall[0].data).not.toHaveProperty('attachments')
	}
	for (const attachments of [[], Array.from({ length: 100 }, (_, i) => {
		const fileID = `cloud://fixture-space/file-${i}.txt`
		return { fileID, url: fileID }
	})]) {
		const res = await runJql(name, 'add', { data: { ...base, attachments } })
		expect(res.ok, res.message).toBe(true)
		expect(add.mock.lastCall[0].data.attachments).toEqual(attachments)
	}
})

test('本机 JQL 拒绝无效初始附件且任务和动态均不写入', async () => {
	const name = 'opendb-task'
	const base = { project_id: project._id, title: '新的任务' }
	const file = { fileID: 'cloud://fixture-space/notes.txt' }
	const cases = [
		[{}, /附件|attachments/],
		[[[]], /参数必须为对象/],
		[[null], /参数必须为对象/],
		[[{ url: file.fileID }], /附件文件 ID 无效/],
		[[{ fileID: 'wxfile://tmp/notes.txt' }], /附件文件 ID 无效/],
		[[{ ...file, url: 'https://user:pass@storage.example/notes.txt' }], /附件 URL 无效/],
		[[{ ...file, size: 1.5 }], /附件大小无效/],
		[[{ ...file, name: '字'.repeat(513) }], /附件 name 无效/],
		[[{ ...file, extname: 'x'.repeat(256) }], /附件 extname 无效/],
		[[{ ...file, path: {} }], /附件 path 无效/],
		[Array.from({ length: 101 }, () => file), /最多 100 个/]
	]
	for (const [attachments, message] of cases) {
		const res = await runJql(name, 'add', { data: { ...base, attachments } })
		expect(res, String(message)).toMatchObject({ ok: false, message: expect.stringMatching(message) })
	}
	const batch = await runJql(name, 'add', { data: [base, { ...base, attachments: [{}] }] })
	expect(batch).toMatchObject({ ok: false, message: '附件文件 ID 无效' })
	expect(collection(name).add).not.toHaveBeenCalled()
	expect(collection('opendb-task-logs').add).not.toHaveBeenCalled()
})

test('本机 JQL 拒绝项目成员和 uni-id admin 更新已有任务的附件', async () => {
	const name = 'opendb-task'
	for (const role of [[], ['admin']]) {
		const res = await runJql(name, 'update', { where: task._id, role, data: { attachments: [] } })
		expect(res).toMatchObject({ ok: false, message: '包含不可修改的字段' })
	}
	expect(collection(name).update).not.toHaveBeenCalled()
	expect(collection('opendb-task-logs').add).not.toHaveBeenCalled()
})

test('本机 JQL 按 UTF-16 码元校验标题和正文上限，保留边界值', async () => {
	const name = 'opendb-task'
	const title = '😀'.repeat(100)
	const content = '😀'.repeat(10000)
	const add = collection(name).add
	add.mockResolvedValue({ id: 'task-new' })
	const data = { project_id: project._id, title, content }
	const accepted = await runJql(name, 'add', { data })
	expect(accepted.ok, accepted.message).toBe(true)
	expect(add).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining(data) }))
	for (const field of ['title', 'content']) {
		const rejected = await runJql(name, 'update', { where: task._id, data: { [field]: `${data[field]}文` } })
		expect(rejected.ok).toBe(false)
	}
	expect(collection(name).update).not.toHaveBeenCalled()
})

test('本机 JQL 合并任务状态与同次编辑的动态，旧标题过长仍可编辑其他字段', async () => {
	const name = 'opendb-task'
	const title = `原${'😀'.repeat(300)}`
	collection(name).get.mockResolvedValue({ data: [{ ...task, title, parent_id: 'parent-a', priority: 1, order: 1 }] })
	collection(name).update.mockResolvedValue({ updated: 1 })
	const data = { status: 2, content: '新的描述', deadline: 0, priority: 0, order: 0 }
	const res = await runJql(name, 'update', { where: task._id, data })
	expect(res.ok, res.message).toBe(true)
	expect(collection(name).update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining(data) }))
	const log = collection('opendb-task-logs').add
	expect(log).toHaveBeenCalledTimes(1)
	const audit = log.mock.lastCall[0].data
	expect(audit).toMatchObject({ action_type: 'complete', parent_task_id: 'parent-a' })
	expect(audit.task_name.length).toBeLessThanOrEqual(200)
	expect(audit.task_name).toMatch(/^原(?:😀)+…$/u)
	expect(audit.action_detail).toContain(`完成了子任务「${audit.task_name}」`)
	for (const detail of ['描述：无 → 新的描述', '截止日期：无 → ', '优先级：普通 → 较低', '排序已变更']) {
		expect(audit.action_detail).toContain(detail)
	}
	expect(audit.action_detail).not.toContain('截止日期：无 → 无')
})

test('本机 JQL 同状态不产生日志，同状态可同时编辑其他字段', async () => {
	const name = 'opendb-task'
	collection(name).get.mockResolvedValue({ data: [{ ...task, status: 2, completion_uid: manager.uid,
		attachments: [{ fileID: 'fixture-file', name: '附件' }] }] })
	const { update } = collection(name)
	update.mockResolvedValue({ updated: 1 })
	const where = task._id
	const data = { status: 2, completion_uid: member.uid }
	const unchanged = await runJql(name, 'update', { where, data })
	expect(unchanged.ok, unchanged.message).toBe(true)
	expect(update.mock.lastCall[0].data).not.toHaveProperty('completion_uid')
	const log = collection('opendb-task-logs').add
	expect(log).not.toHaveBeenCalled()
	const changed = await runJql(name, 'update', { where, data: { ...data, order: 0 } })
	expect(changed.ok, changed.message).toBe(true)
	expect(update.mock.lastCall[0].data).toEqual({ order: 0 })
	expect(log).toHaveBeenCalledTimes(1)
	expect(log.mock.lastCall[0].data).toMatchObject({ action_type: 'update', action_detail: '更新了任务「原任务」：排序已变更' })
	update.mockResolvedValue({ updated: 0 })
	const unwritten = await runJql(name, 'update', { where, data: { status: 0 } })
	expect(unwritten.ok, unwritten.message).toBe(true)
	expect(log).toHaveBeenCalledTimes(1)
})

test('本机 JQL 允许完成和重新打开任务，触发器维护完成信息', async () => {
	const name = 'opendb-task'
	const update = collection(name).update
	update.mockResolvedValue({ updated: 1 })
	const where = task._id
	const earliest = Date.now()
	const complete = await runJql(name, 'update', { where, data: { status: 2 } })
	expect(complete.ok, complete.message).toBe(true)
	expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ data: { status: 2, completion_uid: member.uid, completion_date: expect.any(Number) } }))
	const { completion_date } = update.mock.lastCall[0].data
	expect(completion_date).toBeGreaterThanOrEqual(earliest)
	expect(completion_date).toBeLessThanOrEqual(Date.now())
	collection(name).get.mockResolvedValue({ data: [{ ...task, status: 2 }] })
	const data = { status: 0, completion_uid: null, completion_date: null }
	const reopen = await runJql(name, 'update', { where, data })
	expect(reopen.ok, reopen.message).toBe(true)
	expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ data }))
	expect(collection('opendb-task-logs').add).toHaveBeenCalledTimes(2)
})

test('本机 JQL 只允许现任项目管理员或负责人删除任务', async () => {
	const name = 'opendb-task'
	const remove = collection(name).remove
	remove.mockResolvedValue({ deleted: 1 })
	const where = task._id
	const rejected = await runJql(name, 'remove', { where })
	expect(rejected).toMatchObject({ ok: false, message: expect.stringContaining('只有项目管理员或任务负责人') })
	expect(remove).not.toHaveBeenCalled()
	const res = await runJql(name, 'remove', { where, uid: manager.uid })
	expect(res.ok, res.message).toBe(true)
	expect(remove).toHaveBeenCalledTimes(1)
	expect(collection('opendb-task-logs').add).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ task_id: task._id, action_type: 'delete' }) }))
})

test('本机 JQL 允许成员新建、恢复、清空和删除指定分组', async () => {
	const name = 'task-group'
	const { add, update, remove } = collection(name)
	add.mockResolvedValue({ id: 'group-new' })
	update.mockResolvedValue({ updated: 1 })
	remove.mockResolvedValue({ deleted: 1 })
	const createData = { name: '新的分组', project_id: project._id, order: 0 }
	const created = await runJql(name, 'add', { data: createData })
	expect(created.ok, created.message).toBe(true)
	expect(add).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining(createData) }))
	const restoreData = { archived: false, archived_date: null }
	const restored = await runJql(name, 'update', { where: group._id, data: restoreData })
	expect(restored.ok, restored.message).toBe(true)
	expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: restoreData }))
	const tasks = collection('opendb-task')
	tasks.get.mockResolvedValue({ data: [] })
	tasks.update.mockResolvedValue({ updated: 2 })
	const ungrouped = await runJql('opendb-task', 'update', { where: { group_id: group._id }, data: { group_id: '' } })
	expect(ungrouped.ok, ungrouped.message).toBe(true)
	expect(tasks.update).toHaveBeenCalledWith(expect.objectContaining({ data: { group_id: '' } }))
	const removed = await runJql(name, 'remove', { where: group._id })
	expect(removed.ok, removed.message).toBe(true)
	expect(remove).toHaveBeenCalledTimes(1)
})

test('本机 JQL 只允许仍在项目内的评论作者编辑正文', async () => {
	const name = 'task-comments'
	const { get, update } = collection(name)
	update.mockResolvedValue({ updated: 1 })
	const params = { where: 'comment-a', data: { content: '修改评论' } }
	expect((await runJql(name, 'update', { ...params, uid: manager.uid })).ok).toBe(false)
	expect(update).not.toHaveBeenCalled()
	// JQL 用 limit(1) 查询是否有不满足 doc.user_id 权限的记录，触发器再按主键取评论。
	get.mockImplementation(({ limit }) => ({ data: limit === 1 ? [] : [{ user_id: member.uid, task_id: task._id }] }))
	const res = await runJql(name, 'update', params)
	expect(res.ok, res.message).toBe(true)
	expect(get).toHaveBeenCalledWith(expect.objectContaining({ limit: 1, where: expect.any(Object) }))
	expect(get).toHaveBeenCalledWith(expect.objectContaining({ doc: params.where }))
	expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: params.data }))
	collection('opendb-projects').get.mockResolvedValue({ data: [{ ...project, members: [] }] })
	expect(await runJql(name, 'update', params)).toMatchObject({ ok: false, message: expect.stringContaining('无权编辑该项目的评论') })
	expect(update).toHaveBeenCalledTimes(1)
})

test('本机 JQL 创建项目时限制输入字段并设置创建者为管理员', async () => {
	const name = 'opendb-projects'
	const add = collection(name).add
	add.mockResolvedValue({ id: 'project-new' })
	const data = { name: '新项目', description: '项目说明', cover: { url: 'cloud://fixture', name: 'cover.png', size: 0 }, archived: true }
	for (const [field, value] of Object.entries({ managers: ['outsider'], members: ['outsider'], invite_code: 'INJECTED', invite_code_expires: Date.now(), archived_date: Date.now() })) {
		const denied = await runJql(name, 'add', { data: { ...data, [field]: value } })
		expect(denied).toMatchObject({ ok: false, message: expect.stringContaining('包含不可设置的项目字段') })
	}
	expect(add).not.toHaveBeenCalled()
	const res = await runJql(name, 'add', { data })
	expect(res.ok, res.message).toBe(true)
	expect(add).toHaveBeenCalledWith(expect.objectContaining({ data: { ...data, managers: [member.uid], members: [], archived: false } }))
})

test('本机 JQL 保留旧 action 新建项目并生成初始邀请码', async () => {
	const add = collection('opendb-projects').add
	add.mockResolvedValue({ id: 'project-new' })
	const res = await runJql('opendb-projects', 'add', { action: 'add-project', data: { name: '旧入口项目' } })
	expect(res.ok, res.message).toBe(true)
	expect(add).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
		managers: [member.uid], members: [], archived: false, invite_code: expect.stringMatching(/^[A-Z0-9]{6}$/),
		invite_code_expires: expect.any(Number)
	}) }))
})

test('本机 JQL 保留成员页的项目管理员邀请码更新', async () => {
	const { get, update } = collection('opendb-projects')
	get.mockImplementation(({ doc }) => ({ data: doc === project._id ? [project] : [] }))
	update.mockResolvedValue({ updated: 1 })
	// 单测 mock 会给 JQL 的 && 多套一层数组，使用等价的对象条件走完整写链。
	const where = { _id: project._id, managers: manager.uid }
	const data = { invite_code: 'AB12CD', invite_code_expires: Date.now() + 48 * 60 * 60 * 1000 }
	const params = { where, data, uid: manager.uid }
	const res = await runJql('opendb-projects', 'update', params)
	expect(res.ok, res.message).toBe(true)
	expect(update).toHaveBeenCalledWith(expect.objectContaining({ where, data }))
	const native = await run('projects', 'beforeUpdate', { userInfo: manager, nativeWhere: where, updateData: data })
	expect(native.ok, native.message).toBe(true)
	for (const denied of [
		{ ...params, uid: member.uid, role: ['admin'], where: { ...where, managers: member.uid } },
		{ ...params, data: { ...data, name: '其他字段' } },
		{ ...params, where: { managers: manager.uid } }
	]) {
		expect((await runJql('opendb-projects', 'update', denied)).ok).toBe(false)
	}
	expect(update).toHaveBeenCalledTimes(1)
})

test('本机 JQL 拒绝写入邀请码限流记录，包括 uni-id admin', async () => {
	const name = 'project-invite-rate-limits'
	const data = { window_end: 1700000000000, attempts: 1 }
	for (const role of [[], ['admin']]) {
		for (const operation of ['add', 'update', 'remove']) {
			expect(await runJql(name, operation, { role, where: member.uid, data })).toMatchObject({ ok: false, message: expect.stringMatching(denied) })
		}
	}
	for (const operation of ['add', 'update', 'remove']) expect(collection(name)[operation]).not.toHaveBeenCalled()
})
