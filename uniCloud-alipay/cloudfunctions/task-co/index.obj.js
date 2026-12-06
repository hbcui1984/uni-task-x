const uniIdCommon = require('uni-id-common')
const {
	PROJECTS, isProjectMember, isProjectManager, scopeProjectMembership, taskAudit,
	MAX_TASK_ATTACHMENTS, AttachmentValidationError, checkedAttachments
} = require('project-access')
const { textLengthError, effectiveChanges, buildUpdateAudit, taskName, taskLabel, writeLog } = taskAudit

const TASKS = 'opendb-task'
const LOGS = 'opendb-task-logs'
const COMMENTS = 'task-comments'
const MAX_BODY_BYTES = 64 * 1024
/** 判断 key 是否为 object 自有字段，用于区分省略和显式清空。 */
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

class TaskError extends Error {
	/** 创建可返回给调用者的业务异常，code 是错误码，message 是提示文案。 */
	constructor(code, message) {
		super(message)
		this.code = code
	}
}

/** 抛出使用业务错误码 code 和提示 message 的任务异常。 */
function fail(code, message) {
	throw new TaskError(code, message)
}

/** 用提示 errMsg 和可选结果 data 组装成功响应。 */
function success(errMsg, data) {
	return data === undefined ? { errCode: 0, errMsg } : { errCode: 0, errMsg, data }
}

/** 将异常 error 转为对外错误，非预期异常使用默认错误码 errCode 和提示 errMsg。 */
function safeError(error, errCode, errMsg) {
	// 仅公开已知业务和校验错误，其余异常详情留在服务端日志。
	if (error instanceof TaskError) return { errCode: error.code, errMsg: error.message }
	if (error instanceof AttachmentValidationError) return { errCode: 'PARAM_ERROR', errMsg: error.message }
	console.error('[task-co]', errCode, error)
	return { errCode, errMsg }
}

/** 执行任务操作 work，并使用 errCode 和 errMsg 兜底未预期异常。 */
async function execute(errCode, errMsg, work) {
	try {
		return await work()
	} catch (error) {
		return safeError(error, errCode, errMsg)
	}
}

/** 校验输入 value 是参数对象，拒绝数组及其他类型。 */
function checkedObject(value) {
	if (!value || typeof value !== 'object' || Array.isArray(value) ||
		Object.prototype.toString.call(value) !== '[object Object]') {
		fail('PARAM_ERROR', '参数必须为对象')
	}
	return value
}

/** 判断 value 是否为长度受限的非空字符串 ID。 */
function isId(value) {
	return typeof value === 'string' && value.length <= 256 && value.trim().length > 0
}

/** 校验 ID value，校验失败时以 label 标记出错参数。 */
function checkedId(value, label) {
	if (!isId(value)) fail('PARAM_ERROR', `${label}无效`)
	return value
}

/** 校验任务状态值 value 是否属于支持的状态枚举。 */
function checkedStatus(value) {
	if (![0, 1, 2].includes(value)) fail('PARAM_ERROR', '状态值无效')
	return value
}

/** 根据云对象上下文 context 读取任务参数，普通调用直接使用 params，HTTP 调用解析请求体。 */
function readTaskParams(context, params) {
	if (context.getClientInfo().source !== 'http') return checkedObject(params)
	const http = context.getHttpInfo()
	if (!http || typeof http.body !== 'string' || !http.body.length) {
		fail('PARAM_ERROR', '请求体必须为 JSON 对象')
	}
	let text = http.body
	// 解码前限制编码体长度，再确认能无损还原为 UTF-8 文本。
	if (http.isBase64Encoded) {
		if (text.length > Math.ceil(MAX_BODY_BYTES / 3) * 4 || text.length % 4 !== 0 ||
			!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) {
			fail('PARAM_ERROR', '请求体编码无效或过大')
		}
		const bytes = Buffer.from(text, 'base64')
		text = bytes.toString('utf8')
		if (!Buffer.from(text, 'utf8').equals(bytes)) fail('PARAM_ERROR', '请求体编码无效')
	}
	if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) fail('PARAM_ERROR', '请求体过大')
	let parsed
	try {
		parsed = JSON.parse(text)
	} catch {
		fail('PARAM_ERROR', '请求体必须为有效的 JSON 对象')
	}
	return checkedObject(parsed)
}

/** 从 params 提取公开字段，allowStatus 控制是否可提交状态。项目、父任务、附件与审计字段由各自的业务路径管理。 */
function taskFields(params, allowStatus = false) {
	const fields = {}
	const allowed = ['title', 'content', 'group_id', 'assignee', 'deadline', 'priority', 'order']
	if (allowStatus) allowed.push('status')
	// 仅处理调用者实际提交的白名单字段，避免部分更新清掉未提交的值。
	for (const field of allowed) {
		if (!has(params, field)) continue
		const value = params[field]
		// 各字段使用各自的类型和空值约定，引用、时间戳和枚举分别校验。
		switch (field) {
			case 'title':
				if (typeof value !== 'string' || !value.trim()) fail('PARAM_ERROR', '标题不能为空')
				break
			case 'content':
				if (typeof value !== 'string' && value !== null) fail('PARAM_ERROR', '任务描述无效')
				break
			case 'group_id':
			case 'assignee':
				if (value !== '' && value !== null) checkedId(value, field)
				break
			case 'deadline':
				if (value !== null && value !== '' && !Number.isSafeInteger(value)) fail('PARAM_ERROR', '截止日期无效')
				break
			case 'priority':
				if (![0, 1, 2, 3].includes(value)) fail('PARAM_ERROR', '优先级无效')
				break
			case 'order':
				if (!Number.isSafeInteger(value)) fail('PARAM_ERROR', '排序号无效')
				break
			case 'status':
				checkedStatus(value)
				break
		}
		// 对允许清空的字段归一化空值，以匹配存储约定。
		fields[field] = value
		if ((field === 'content' || field === 'assignee') && value === null) fields[field] = ''
		if ((field === 'group_id' || field === 'deadline') && value === '') fields[field] = null
	}
	const lengthError = textLengthError(fields)
	if (lengthError) fail('PARAM_ERROR', lengthError)
	return fields
}

/** 从数据库或事务 database 的 collection 集合读取 ID 为 id 的单条文档。 */
async function findDoc(database, collection, id) {
	const { data } = await database.collection(collection).doc(id).get()
	// 普通查询返回数组，事务内的单文档读取通常返回对象。
	return Array.isArray(data) ? data[0] : data
}

/** 在 database 中读取项目 projectId，只有成员 uid 才可访问。 */
async function requireProject(database, projectId, uid) {
	if (!isId(projectId)) fail('PERMISSION_DENIED', '您没有该项目的访问权限')
	const project = await findDoc(database, PROJECTS, projectId)
	if (!isProjectMember(project, uid)) fail('PERMISSION_DENIED', '您没有该项目的访问权限')
	return project
}

/** 从 database 读取任务 taskId 及所属项目，并校验用户 uid 的成员权限。 */
async function requireTask(database, taskId, uid) {
	if (!isId(taskId)) fail('TASK_NOT_FOUND', '任务不存在')
	const task = await findDoc(database, TASKS, taskId)
	if (!task) fail('TASK_NOT_FOUND', '任务不存在')
	return { task, project: await requireProject(database, task.project_id, uid) }
}

/** 校验 uid 是否为任务 task 的负责人或项目 project 的管理员。 */
function requireTaskDeleteRole(task, project, uid) {
	if (task.assignee !== uid && !isProjectManager(project, uid)) {
		fail('PERMISSION_DENIED', '只有项目管理员或任务负责人可以删除任务')
	}
}

/** 在 database 中读取评论 commentId 及其任务，同时验证作者 uid 和当前项目权限。 */
async function requireOwnedComment(database, commentId, uid) {
	const comment = await findDoc(database, COMMENTS, commentId)
	if (!comment) fail('COMMENT_NOT_FOUND', '评论不存在')
	if (comment.user_id !== uid) fail('PERMISSION_DENIED', '只有评论作者可以删除评论')
	const { task } = await requireTask(database, comment.task_id, uid)
	return { comment, task }
}

/** 验证 fields 中拟变更的负责人是否属于 project，oldTask 提供更新前的负责人。 */
function checkAssignee(project, fields, oldTask = {}) {
	if (fields.assignee && fields.assignee !== oldTask.assignee && !isProjectMember(project, fields.assignee)) {
		fail('PARAM_ERROR', '负责人必须是项目成员')
	}
}

/** 通过 database 校验 fields 中变更的分组属于 projectId、负责人属于 project，以 oldTask 为旧值快照。 */
async function checkTaskReferences(database, projectId, project, fields, oldTask = {}) {
	checkAssignee(project, fields, oldTask)
	// 清空分组和保留现有分组都无需额外查库。
	if (fields.group_id && fields.group_id !== oldTask.group_id) {
		const group = await findDoc(database, 'task-group', fields.group_id)
		if (!group || group.project_id !== projectId) fail('PARAM_ERROR', '分组不属于该项目')
	}
}

/** 比较输入 params 与任务 task 的项目 ID，拒绝借更新接口迁移项目。 */
function checkProjectUpdate(params, task) {
	if (has(params, 'project_id') && params.project_id !== task.project_id) {
		fail('PROJECT_CHANGE_NOT_ALLOWED', '任务不能通过此接口转移项目')
	}
}

/** 校验任务 task 中位置 index 的附件仍是调用者指定的文件 fileId。 */
function requireAttachment(task, index, fileId) {
	const { attachments } = task
	if (!Array.isArray(attachments) || !attachments[index]) {
		fail('ATTACHMENT_NOT_FOUND', '附件不存在')
	}
	// 即使位置仍存在，也要核对文件 ID，防止并发重排后删错条目。
	if (attachments[index].fileID !== fileId) fail('ATTACHMENT_NOT_MATCH', '附件不匹配')
	return attachments
}

/** 通过 database 在事务中执行 work，提交前重新校验操作者 uid 的项目权限。 */
async function inTransaction(database, uid, work) {
	const transaction = await database.startTransaction()
	try {
		const { projectId, result, checkProject } = await work(transaction)
		// 事务可能仍看到旧快照。提交前从事务外读取最新项目成员关系。
		const project = await requireProject(database, projectId, uid)
		if (checkProject) checkProject(project)
		await transaction.commit()
		return result
	} catch (error) {
		try {
			await transaction.rollback()
		} catch (rollbackError) {
			console.error('[task-co] 事务回滚失败', rollbackError)
		}
		throw error
	}
}

/** 为操作人 uid 生成任务更新时间和更新人字段。 */
function auditFields(uid) {
	return { update_uid: uid, update_time: Date.now() }
}

/** 生成任务状态 status 对应的写入字段。完成时记录 uid 和 time，其他状态使用 database 的指令移除完成信息。 */
function stateFields(database, status, uid, time) {
	return status === 2
		? { status, completion_uid: uid, completion_date: time }
		: { status, completion_uid: database.command.remove(), completion_date: database.command.remove() }
}

/** 在 transaction 中保存任务 task 的变更 changes 及用户 uid 的日志，database 用于数据库命令和审计辅助查询。 */
async function writeTaskUpdate(database, transaction, task, changes, uid) {
	const audit = auditFields(uid)
	const data = { ...changes, ...audit }
	// 只有状态实际变化时才同步刷新或清理完成信息。
	if (has(changes, 'status')) Object.assign(data, stateFields(database, changes.status, uid, audit.update_time))
	const { action, detail } = await buildUpdateAudit(database, task, changes)
	const result = await transaction.collection(TASKS).doc(task._id).update(data)
	assertAffected(result, 'updated')
	await writeLog(transaction, task, uid, action, detail)
}

/** 检查写入结果 result 的计数字段 field 恰好为一，其他值视为写入冲突。 */
function assertAffected(result, field) {
	if (result?.[field] !== 1) fail('WRITE_CONFLICT', '数据已变更，请刷新后重试')
}

/** 从 params 解析分页窗口，pageName 是页码字段名，defaultSize 是默认每页条数。 */
function pagination(params, pageName, defaultSize) {
	/** 将 value 解析为正整数，省略时使用 fallback。 */
	function positiveInt(value, fallback) {
		if (value === undefined || value === null || value === '') return fallback
		const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
		if (!Number.isSafeInteger(number) || number < 1) fail('PARAM_ERROR', '分页参数无效')
		return number
	}
	const page = positiveInt(params[pageName], 1)
	const pageSize = Math.min(positiveInt(params.pageSize, defaultSize), 1000)
	const skip = (page - 1) * pageSize
	// 将分页偏移限制在数据库可接受的整数范围内。
	if (!Number.isSafeInteger(skip) || skip > 2147483647) fail('PARAM_ERROR', '分页参数超出范围')
	return { page, pageSize, skip }
}

/** 用 database 的查询命令构造日志筛选。params 提供用户和时间范围，projectId 指定项目模式。 */
function logFilters(database, params, projectId) {
	const filter = {}
	if (projectId) filter.project_id = projectId
	// 只有跨项目的用户动态支持按操作者筛选。
	if (!projectId && params.user_id !== undefined && params.user_id !== '') {
		filter.user_id = checkedId(params.user_id, '用户ID')
	}
	const { start_time: start, end_time: end } = params
	const bounds = []
	if (start !== undefined && start !== null) {
		if (!Number.isSafeInteger(start)) fail('PARAM_ERROR', '开始时间无效')
		bounds.push(database.command.gte(start))
	}
	if (end !== undefined && end !== null) {
		if (!Number.isSafeInteger(end)) fail('PARAM_ERROR', '结束时间无效')
		bounds.push(database.command.lte(end))
	}
	// 时间范围支持单边限制，双边范围按交集查询并拒绝反向区间。
	if (bounds.length === 2 && start > end) fail('PARAM_ERROR', '开始时间不能晚于结束时间')
	if (bounds.length) filter.create_time = bounds.length === 1 ? bounds[0] : database.command.and(bounds)
	return filter
}

/** 从 database 读取 uid 有权访问的日志。params 提供筛选和分页，projectId 可限制到单个项目。 */
async function readLogs(database, uid, params, projectId) {
	const { page, pageSize, skip } = pagination(params, 'page', 20)
	const filter = logFilters(database, params, projectId)
	const cmd = database.command
	const $ = cmd.aggregate
	const collection = database.collection(LOGS)
	/** 为日志列表及统计分别创建带项目权限约束的聚合查询。 */
	const scoped = () => scopeProjectMembership(collection.aggregate().match(filter), cmd, uid, 'project')
	// 注销账号的评论日志保留事件，展示时替换原评论描述。
	const projection = {
		_id: 1, action_type: 1, task_id: 1, task_name: 1, create_time: 1,
		action_detail: $.cond({
			if: $.and([$.eq(['$action_type', 'comment']), $.eq(['$user.status', 4])]),
			then: '已注销用户发表了评论', else: '$action_detail'
		}),
		'user._id': 1, 'user.username': 1, 'user.nickname': 1
	}
	if (!projectId) Object.assign(projection, { project_id: 1, 'project._id': 1, 'project.name': 1 })
	const [list, totals] = await Promise.all([
		scoped().sort({ create_time: -1, _id: -1 }).skip(skip).limit(pageSize)
			.lookup({ from: 'uni-id-users', localField: 'user_id', foreignField: '_id', as: 'user' })
			.addFields({ user: $.arrayElemAt(['$user', 0]) }).project(projection).end(),
		scoped().group({ _id: null, total: $.sum(1) }).end()
	])
	return success('获取成功', { list: list.data, total: totals.data[0]?.total ?? 0, page, pageSize })
}

module.exports = {
	/** 验证请求会话，保存已认证用户及当前调用的数据库句柄。 */
	async _before() {
		try {
			const token = this.getUniIdToken()
			if (!token) fail('TOKEN_INVALID', '缺少token')
			const auth = uniIdCommon.createInstance({ clientInfo: this.getClientInfo() })
			const payload = await auth.checkToken(token)
			// 仅保留已知的会话错误码，其他校验失败统一为凭证无效。
			if (payload?.errCode || !isId(payload?.uid)) {
				const code = payload?.errCode
				const publicCodes = ['TOKEN_EXPIRED', 'uni-id-token-expired', 'uni-id-check-token-failed',
					'uni-id-account-not-exists', 'uni-id-account-banned', 'uni-id-account-auditing',
					'uni-id-account-audit-failed', 'uni-id-account-closed']
				fail(publicCodes.includes(code) ? code : 'TOKEN_INVALID', '登录状态无效，请重新登录')
			}
			this.userInfo = { uid: payload.uid }
			this.db = uniCloud.database()
		} catch (error) {
			throw safeError(error, 'AUTH_FAILED', '登录校验失败，请稍后重试')
		}
	},

	/** 转发云对象执行结果 result，框架传入异常 error 时继续抛出。 */
	_after(error, result) {
		// _before 已清洗认证错误。其余业务错误由 execute 统一转换。
		if (error) throw error
		return result
	},

	/** 分页读取当前用户可见的动态，params 提供操作者、时间和分页条件。 */
	async getUserLogs(params = {}) {
		return execute('GET_USER_LOGS_FAILED', '获取用户动态失败', () =>
			readLogs(this.db, this.userInfo.uid, checkedObject(params)))
	},

	/** 分页读取项目动态，params 提供项目 ID、时间和分页条件。 */
	async getProjectLogs(params = {}) {
		// 查询前后都确认项目成员身份，以应对读取期间的撤权。
		return execute('GET_PROJECT_LOGS_FAILED', '获取项目动态失败', async () => {
			const projectId = checkedId(checkedObject(params).project_id, '项目ID')
			const uid = this.userInfo.uid
			await requireProject(this.db, projectId, uid)
			const result = await readLogs(this.db, uid, params, projectId)
			await requireProject(this.db, projectId, uid)
			return result
		})
	},

	/** 分页读取指定项目的任务，params 提供项目、状态、负责人和分页条件。 */
	async getTaskList(params = {}) {
		// 列表和总数共用筛选条件，返回前再次确认项目权限。
		return execute('GET_TASK_LIST_FAILED', '获取任务列表失败', async () => {
			const query = { project_id: checkedId(checkedObject(params).project_id, '项目ID') }
			if (params.status !== undefined) query.status = checkedStatus(params.status)
			if (params.assignee !== undefined && params.assignee !== '') query.assignee = checkedId(params.assignee, '负责人ID')
			const { page: pageId, pageSize, skip } = pagination(params, 'pageId', 10)
			await requireProject(this.db, query.project_id, this.userInfo.uid)
			const collection = this.db.collection(TASKS)
			const [list, count] = await Promise.all([
				collection.where(query).orderBy('create_date', 'desc').orderBy('_id', 'desc').skip(skip).limit(pageSize).get(),
				collection.where(query).count()
			])
			await requireProject(this.db, query.project_id, this.userInfo.uid)
			return success('获取任务列表成功', { list: list.data, total: count.total, pageId, pageSize })
		})
	},

	/** 创建未开始的任务。普通调用的 params 提供项目 ID 和公开任务字段，HTTP 调用使用请求体。 */
	async addTask(params) {
		// 对输入和项目引用完成校验后再应用新任务默认值并写入。
		return execute('ADD_TASK_FAILED', '任务添加失败', async () => {
			const input = readTaskParams(this, params)
			const projectId = checkedId(input.project_id, '项目ID')
			const fields = taskFields(input)
			if (!fields.title) fail('PARAM_ERROR', '标题不能为空')
			const uid = this.userInfo.uid
			const project = await requireProject(this.db, projectId, uid)
			await checkTaskReferences(this.db, projectId, project, fields)
			// 分组查询跨越一次数据库请求，写入前再确认成员关系。
			if (fields.group_id) checkAssignee(await requireProject(this.db, projectId, uid), fields)
			const result = await this.db.collection(TASKS).add({
				content: '', group_id: null, assignee: '', deadline: null, priority: 1, order: 0,
				...fields, project_id: projectId, status: 0, create_date: Date.now(), attachments: []
			})
			return success('任务添加成功', { task_id: result.id })
		})
	},

	/** 部分更新已有任务并记录有效变更。params 提供任务 ID 和拟改字段，HTTP 调用使用请求体。 */
	async updateTask(params) {
		// 比较拟改字段和任务快照，仅将有效更新交给事务。
		return execute('UPDATE_TASK_FAILED', '任务更新失败', async () => {
			const input = readTaskParams(this, params)
			const taskId = checkedId(input.id, '任务ID')
			const fields = taskFields(input, true)
			const uid = this.userInfo.uid
			const { task, project } = await requireTask(this.db, taskId, uid)
			checkProjectUpdate(input, task)
			const pending = effectiveChanges(task, fields)
			// 重复提交相同值时不写任务或审计日志。
			if (!Object.keys(pending).length) return success('任务更新成功', { task_id: taskId })
			// 先给出参数及权限错误，开启事务后以事务内的任务与项目快照为准。
			await checkTaskReferences(this.db, task.project_id, project, pending, task)
			// 在 transaction 内重算差异，按最新读取到的任务快照校验引用并写入。
			await inTransaction(this.db, uid, async transaction => {
				const current = await requireTask(transaction, taskId, uid)
				checkProjectUpdate(input, current.task)
				const changes = effectiveChanges(current.task, fields)
				const projectId = current.task.project_id
				if (!Object.keys(changes).length) return { projectId }
				await checkTaskReferences(transaction, projectId, current.project, changes, current.task)
				await writeTaskUpdate(this.db, transaction, current.task, changes, uid)
				return { projectId, checkProject: project => checkAssignee(project, changes) }
			})
			return success('任务更新成功', { task_id: taskId })
		})
	},

	/** 将任务 taskId 切换到状态 newStatus，并同步任务完成信息和日志。 */
	async changeState(taskId, newStatus) {
		// 在开启事务前先校验目标状态及任务权限，拒绝无效或重复请求。
		return execute('CHANGE_STATE_FAILED', '状态更新失败', async () => {
			checkedId(taskId, '任务ID')
			checkedStatus(newStatus)
			const uid = this.userInfo.uid
			const current = await requireTask(this.db, taskId, uid)
			if (current.task.status === newStatus) fail('STATUS_UNCHANGED', '任务状态未变化')
			// 在 transaction 内再次检查状态，避免并发请求重复记录同一次转换。
			await inTransaction(this.db, uid, async transaction => {
				const { task } = await requireTask(transaction, taskId, uid)
				if (task.status === newStatus) fail('STATUS_UNCHANGED', '任务状态未变化')
				await writeTaskUpdate(this.db, transaction, task, { status: newStatus }, uid)
				return { projectId: task.project_id }
			})
			return success('状态更新成功')
		})
	},

	/** 删除任务并写入删除日志，params.taskId 指定目标任务。 */
	async deleteTask(params = {}) {
		// 在事务外预检角色，再在事务内执行删除及审计。
		return execute('DELETE_TASK_FAILED', '任务删除失败', async () => {
			const taskId = checkedId(checkedObject(params).taskId, '任务ID')
			const uid = this.userInfo.uid
			const current = await requireTask(this.db, taskId, uid)
			requireTaskDeleteRole(current.task, current.project, uid)
			// 在 transaction 中复核删除角色并写入任务及日志，提交前还会复核角色。
			await inTransaction(this.db, uid, async transaction => {
				const { task, project } = await requireTask(transaction, taskId, uid)
				requireTaskDeleteRole(task, project, uid)
				const result = await transaction.collection(TASKS).doc(taskId).remove()
				assertAffected(result, 'deleted')
				await writeLog(transaction, task, uid, 'delete', `删除了${taskLabel(task)}`)
				return { projectId: task.project_id, checkProject: project => requireTaskDeleteRole(task, project, uid) }
			})
			// 附件引用由客户端提供，无法据此确认文件归属或是否仍被引用。
			return success('删除成功')
		})
	},

	/** 向任务 taskId 追加附件引用 attachments，返回追加后的列表。 */
	async appendAttachments(taskId, attachments) {
		// 先校验提交的附件批次，再读取任务并交给事务合并。
		return execute('APPEND_ATTACHMENTS_FAILED', '附件保存失败', async () => {
			checkedId(taskId, '任务ID')
			const incoming = checkedAttachments(attachments)
			const uid = this.userInfo.uid
			await requireTask(this.db, taskId, uid)
			// 以 transaction 中读到的附件列表为准去重、校验总量并保存。
			return inTransaction(this.db, uid, async transaction => {
				const { task } = await requireTask(transaction, taskId, uid)
				const current = Array.isArray(task.attachments) ? task.attachments : []
				const fileIds = new Set(current.map(item => item?.fileID))
				// 对单条上传引用 item 同时排除已有文件和本批次的重复文件。
				const additions = incoming.filter(item => {
					if (fileIds.has(item.fileID)) return false
					fileIds.add(item.fileID)
					return true
				})
				let next = current
				// 全部重复时沿用原列表，不重复写入或生成更新日志。
				if (additions.length) {
					if (current.length + additions.length > MAX_TASK_ATTACHMENTS) {
						fail('ATTACHMENT_LIMIT', `单个任务最多保留 ${MAX_TASK_ATTACHMENTS} 个附件`)
					}
					next = [...current, ...additions]
					await writeTaskUpdate(this.db, transaction, task, { attachments: next }, uid)
				}
				return { projectId: task.project_id, result: success('附件保存成功', { attachments: next }) }
			})
		})
	},

	/** 从任务 taskId 移除位置 index 的附件引用，item 提供用于防止错删的文件 ID。 */
	async deleteAttachment(taskId, index, item) {
		// 校验客户端提交的位置与文件 ID 后，再进入事务复核并移除引用。
		return execute('DELETE_ATTACHMENT_FAILED', '附件删除失败', async () => {
			checkedId(taskId, '任务ID')
			if (!Number.isSafeInteger(index) || index < 0) fail('PARAM_ERROR', '附件索引无效')
			const fileId = checkedObject(item).fileID
			if (typeof fileId !== 'string' || !fileId.trim()) fail('PARAM_ERROR', '附件信息不完整')
			const uid = this.userInfo.uid
			const current = await requireTask(this.db, taskId, uid)
			requireAttachment(current.task, index, fileId)
			// 使用 transaction 内的附件快照重新确认目标位置和文件 ID。
			await inTransaction(this.db, uid, async transaction => {
				const { task } = await requireTask(transaction, taskId, uid)
				const attachments = requireAttachment(task, index, fileId)
				const remaining = attachments.filter((_, position) => position !== index)
				await writeTaskUpdate(this.db, transaction, task, { attachments: remaining }, uid)
				return { projectId: task.project_id }
			})
			// 当前附件由客户端写入，引用本身无法证明文件归属或排他性，保留存储对象。
			return success('删除成功')
		})
	},

	/** 发表评论并写入任务动态，params 提供任务 ID、评论正文和可选提及用户。 */
	async addComment(params = {}) {
		// 先校验评论内容和项目权限，再用已认证身份发出评论。
		return execute('ADD_COMMENT_FAILED', '评论失败', async () => {
			const taskId = checkedId(checkedObject(params).task_id, '任务ID')
			const { content, mentioned_users: mentions } = params
			if (typeof content !== 'string' || !content.trim()) fail('PARAM_ERROR', '评论内容不能为空')
			if (content.length > 2000) fail('COMMENT_TOO_LONG', '评论内容不能超过2000字')
			// 提及名单可省略，传入时必须是有效用户 ID 数组。
			if (mentions != null && (!Array.isArray(mentions) || !mentions.every(isId))) {
				fail('PARAM_ERROR', '提及用户无效')
			}
			const uid = this.userInfo.uid
			await requireTask(this.db, taskId, uid)
			// 在 transaction 中一起保存评论和动态，评论动态只关联当前任务。
			const commentId = await inTransaction(this.db, uid, async transaction => {
				const { task } = await requireTask(transaction, taskId, uid)
				const data = { task_id: taskId, content, user_id: uid, create_time: Date.now() }
				if (mentions?.length) data.mentioned_users = mentions
				const result = await transaction.collection(COMMENTS).add(data)
				await writeLog(transaction, task, uid, 'comment', `评论了任务「${taskName(task)}」`, false)
				return { projectId: task.project_id, result: result.id }
			})
			return success('评论成功', { comment_id: commentId })
		})
	},

	/** 由评论作者删除自己的评论并写日志，params.comment_id 指定评论 ID。 */
	async deleteComment(params = {}) {
		// 作者身份和现有项目权限均通过后才开启删除事务。
		return execute('DELETE_COMMENT_FAILED', '评论删除失败', async () => {
			const commentId = checkedId(checkedObject(params).comment_id, '评论ID')
			const uid = this.userInfo.uid
			await requireOwnedComment(this.db, commentId, uid)
			// 使用 transaction 内的快照复核作者与项目权限，再一起写入删除及日志。
			await inTransaction(this.db, uid, async transaction => {
				const { comment, task } = await requireOwnedComment(transaction, commentId, uid)
				const result = await transaction.collection(COMMENTS).doc(commentId).remove()
				assertAffected(result, 'deleted')
				await writeLog(transaction, task, uid, 'delete_comment', `删除了任务「${taskName(task)}」的评论`, false)
				return { projectId: task.project_id }
			})
			return success('删除成功')
		})
	}
}
