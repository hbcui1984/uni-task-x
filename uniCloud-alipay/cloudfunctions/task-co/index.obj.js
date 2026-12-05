const uniIdCommon = require('uni-id-common')
const { PROJECTS, isProjectMember, isProjectManager, scopeProjectMembership, taskAudit } = require('project-access')
const { textLengthError, effectiveChanges, buildUpdateAudit, taskName, taskLabel, writeLog } = taskAudit

const TASKS = 'opendb-task'
const LOGS = 'opendb-task-logs'
const COMMENTS = 'task-comments'
const MAX_BODY_BYTES = 64 * 1024
const MAX_ATTACHMENT_BATCH = 9
const MAX_TASK_ATTACHMENTS = 100
const ATTACHMENT_TEXT_LIMITS = { name: 512, extname: 255, path: 4096 }
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

class TaskError extends Error {
	constructor(code, message) {
		super(message)
		this.code = code
	}
}

function fail(code, message) {
	throw new TaskError(code, message)
}

function success(errMsg, data) {
	return data === undefined ? { errCode: 0, errMsg } : { errCode: 0, errMsg, data }
}

function safeError(error, errCode, errMsg) {
	if (error instanceof TaskError) return { errCode: error.code, errMsg: error.message }
	console.error('[task-co]', errCode, error)
	return { errCode, errMsg }
}

async function execute(errCode, errMsg, work) {
	try {
		return await work()
	} catch (error) {
		return safeError(error, errCode, errMsg)
	}
}

function checkedObject(value) {
	if (!value || typeof value !== 'object' || Array.isArray(value) ||
		Object.prototype.toString.call(value) !== '[object Object]') {
		fail('PARAM_ERROR', '参数必须为对象')
	}
	return value
}

function isId(value) {
	return typeof value === 'string' && value.length <= 256 && value.trim().length > 0
}

function checkedId(value, label) {
	if (!isId(value)) fail('PARAM_ERROR', `${label}无效`)
	return value
}

function checkedStatus(value) {
	if (![0, 1, 2].includes(value)) fail('PARAM_ERROR', '状态值无效')
	return value
}

function readTaskParams(context, params) {
	if (context.getClientInfo().source !== 'http') return checkedObject(params)
	const http = context.getHttpInfo()
	if (!http || typeof http.body !== 'string' || !http.body.length) {
		fail('PARAM_ERROR', '请求体必须为 JSON 对象')
	}
	let text = http.body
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

// 只提取公开字段。项目、父任务、附件与审计字段由各自的业务路径管理。
function taskFields(params, allowStatus = false) {
	const fields = {}
	const allowed = ['title', 'content', 'group_id', 'assignee', 'deadline', 'priority', 'order']
	if (allowStatus) allowed.push('status')
	for (const field of allowed) {
		if (!has(params, field)) continue
		const value = params[field]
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
		fields[field] = value
		if ((field === 'content' || field === 'assignee') && value === null) fields[field] = ''
		if ((field === 'group_id' || field === 'deadline') && value === '') fields[field] = null
	}
	const lengthError = textLengthError(fields)
	if (lengthError) fail('PARAM_ERROR', lengthError)
	return fields
}

async function findDoc(database, collection, id) {
	const { data } = await database.collection(collection).doc(id).get()
	// 普通查询返回数组，事务内的单文档读取通常返回对象。
	return Array.isArray(data) ? data[0] : data
}

async function requireProject(database, projectId, uid) {
	if (!isId(projectId)) fail('PERMISSION_DENIED', '您没有该项目的访问权限')
	const project = await findDoc(database, PROJECTS, projectId)
	if (!isProjectMember(project, uid)) fail('PERMISSION_DENIED', '您没有该项目的访问权限')
	return project
}

async function requireTask(database, taskId, uid) {
	if (!isId(taskId)) fail('TASK_NOT_FOUND', '任务不存在')
	const task = await findDoc(database, TASKS, taskId)
	if (!task) fail('TASK_NOT_FOUND', '任务不存在')
	return { task, project: await requireProject(database, task.project_id, uid) }
}

function requireTaskDeleteRole(task, project, uid) {
	if (task.assignee !== uid && !isProjectManager(project, uid)) {
		fail('PERMISSION_DENIED', '只有项目管理员或任务负责人可以删除任务')
	}
}

async function requireOwnedComment(database, commentId, uid) {
	const comment = await findDoc(database, COMMENTS, commentId)
	if (!comment) fail('COMMENT_NOT_FOUND', '评论不存在')
	if (comment.user_id !== uid) fail('PERMISSION_DENIED', '只有评论作者可以删除评论')
	const { task } = await requireTask(database, comment.task_id, uid)
	return { comment, task }
}

function checkAssignee(project, fields, oldTask = {}) {
	if (fields.assignee && fields.assignee !== oldTask.assignee && !isProjectMember(project, fields.assignee)) {
		fail('PARAM_ERROR', '负责人必须是项目成员')
	}
}

async function checkTaskReferences(database, projectId, project, fields, oldTask = {}) {
	checkAssignee(project, fields, oldTask)
	if (fields.group_id && fields.group_id !== oldTask.group_id) {
		const group = await findDoc(database, 'task-group', fields.group_id)
		if (!group || group.project_id !== projectId) fail('PARAM_ERROR', '分组不属于该项目')
	}
}

function checkProjectUpdate(params, task) {
	if (has(params, 'project_id') && params.project_id !== task.project_id) {
		fail('PROJECT_CHANGE_NOT_ALLOWED', '任务不能通过此接口转移项目')
	}
}

function validAttachmentReference(value) {
	if (typeof value !== 'string' || value.length > 4096 || /[\s\u0000-\u001f\u007f\\]/u.test(value) ||
		!/^(?:cloud|https?):\/\//.test(value)) return false
	try {
		const url = new URL(value)
		return Boolean(url.hostname && !url.username && !url.password)
	} catch {
		return false
	}
}

function checkedAttachments(attachments) {
	if (!Array.isArray(attachments) || attachments.length < 1 || attachments.length > MAX_ATTACHMENT_BATCH) {
		fail('PARAM_ERROR', `每次可追加 1 至 ${MAX_ATTACHMENT_BATCH} 个附件`)
	}
	return Array.from(attachments, value => {
		const item = checkedObject(value)
		if (!validAttachmentReference(item.fileID)) fail('PARAM_ERROR', '附件文件 ID 无效')
		const url = item.url === undefined || item.url === '' ? item.fileID : item.url
		if (!validAttachmentReference(url)) fail('PARAM_ERROR', '附件 URL 无效')
		const attachment = { fileID: item.fileID, url }
		for (const [field, limit] of Object.entries(ATTACHMENT_TEXT_LIMITS)) {
			if (item[field] === undefined) continue
			if (typeof item[field] !== 'string' || item[field].length > limit) fail('PARAM_ERROR', `附件 ${field} 无效`)
			attachment[field] = item[field]
		}
		if (item.size !== undefined) {
			if (!Number.isSafeInteger(item.size) || item.size < 0) fail('PARAM_ERROR', '附件大小无效')
			attachment.size = item.size
		}
		return attachment
	})
}

function requireAttachment(task, index, fileId) {
	const { attachments } = task
	if (!Array.isArray(attachments) || !attachments[index]) {
		fail('ATTACHMENT_NOT_FOUND', '附件不存在')
	}
	if (attachments[index].fileID !== fileId) fail('ATTACHMENT_NOT_MATCH', '附件不匹配')
	return attachments
}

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

function auditFields(uid) {
	return { update_uid: uid, update_time: Date.now() }
}

function stateFields(database, status, uid, time) {
	return status === 2
		? { status, completion_uid: uid, completion_date: time }
		: { status, completion_uid: database.command.remove(), completion_date: database.command.remove() }
}

async function writeTaskUpdate(database, transaction, task, changes, uid) {
	const audit = auditFields(uid)
	const data = { ...changes, ...audit }
	if (has(changes, 'status')) Object.assign(data, stateFields(database, changes.status, uid, audit.update_time))
	const { action, detail } = await buildUpdateAudit(database, task, changes)
	const result = await transaction.collection(TASKS).doc(task._id).update(data)
	assertAffected(result, 'updated')
	await writeLog(transaction, task, uid, action, detail)
}

function assertAffected(result, field) {
	if (result?.[field] !== 1) fail('WRITE_CONFLICT', '数据已变更，请刷新后重试')
}

function pagination(params, pageName, defaultSize) {
	function positiveInt(value, fallback) {
		if (value === undefined || value === null || value === '') return fallback
		const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
		if (!Number.isSafeInteger(number) || number < 1) fail('PARAM_ERROR', '分页参数无效')
		return number
	}
	const page = positiveInt(params[pageName], 1)
	const pageSize = Math.min(positiveInt(params.pageSize, defaultSize), 1000)
	const skip = (page - 1) * pageSize
	if (!Number.isSafeInteger(skip) || skip > 2147483647) fail('PARAM_ERROR', '分页参数超出范围')
	return { page, pageSize, skip }
}

function logFilters(database, params, projectId) {
	const filter = {}
	if (projectId) filter.project_id = projectId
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
	if (bounds.length === 2 && start > end) fail('PARAM_ERROR', '开始时间不能晚于结束时间')
	if (bounds.length) filter.create_time = bounds.length === 1 ? bounds[0] : database.command.and(bounds)
	return filter
}

async function readLogs(database, uid, params, projectId) {
	const { page, pageSize, skip } = pagination(params, 'page', 20)
	const filter = logFilters(database, params, projectId)
	const cmd = database.command
	const $ = cmd.aggregate
	const collection = database.collection(LOGS)
	// 在分页与汇总前联表鉴权，无需预取或截断项目清单。
	const scoped = () => scopeProjectMembership(collection.aggregate().match(filter), cmd, uid, 'project')
	const projection = {
		_id: 1, action_type: 1, task_id: 1, task_name: 1, action_detail: 1, create_time: 1,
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
	async _before() {
		try {
			const token = this.getUniIdToken()
			if (!token) fail('TOKEN_INVALID', '缺少token')
			const auth = uniIdCommon.createInstance({ clientInfo: this.getClientInfo() })
			const payload = await auth.checkToken(token)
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

	_after(error, result) {
		// _before 已清洗认证错误。其余业务错误由 execute 统一转换。
		if (error) throw error
		return result
	},

	async getUserLogs(params = {}) {
		return execute('GET_USER_LOGS_FAILED', '获取用户动态失败', () =>
			readLogs(this.db, this.userInfo.uid, checkedObject(params)))
	},

	async getProjectLogs(params = {}) {
		return execute('GET_PROJECT_LOGS_FAILED', '获取项目动态失败', async () => {
			const projectId = checkedId(checkedObject(params).project_id, '项目ID')
			const uid = this.userInfo.uid
			await requireProject(this.db, projectId, uid)
			const result = await readLogs(this.db, uid, params, projectId)
			await requireProject(this.db, projectId, uid)
			return result
		})
	},

	async getTaskList(params = {}) {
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

	async addTask(params) {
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

	async updateTask(params) {
		return execute('UPDATE_TASK_FAILED', '任务更新失败', async () => {
			const input = readTaskParams(this, params)
			const taskId = checkedId(input.id, '任务ID')
			const fields = taskFields(input, true)
			const uid = this.userInfo.uid
			const { task, project } = await requireTask(this.db, taskId, uid)
			checkProjectUpdate(input, task)
			const pending = effectiveChanges(task, fields)
			if (!Object.keys(pending).length) return success('任务更新成功', { task_id: taskId })
			// 先给出参数及权限错误，开启事务后以事务内的任务与项目快照为准。
			await checkTaskReferences(this.db, task.project_id, project, pending, task)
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

	async changeState(taskId, newStatus) {
		return execute('CHANGE_STATE_FAILED', '状态更新失败', async () => {
			checkedId(taskId, '任务ID')
			checkedStatus(newStatus)
			const uid = this.userInfo.uid
			const current = await requireTask(this.db, taskId, uid)
			if (current.task.status === newStatus) fail('STATUS_UNCHANGED', '任务状态未变化')
			await inTransaction(this.db, uid, async transaction => {
				const { task } = await requireTask(transaction, taskId, uid)
				if (task.status === newStatus) fail('STATUS_UNCHANGED', '任务状态未变化')
				await writeTaskUpdate(this.db, transaction, task, { status: newStatus }, uid)
				return { projectId: task.project_id }
			})
			return success('状态更新成功')
		})
	},

	async deleteTask(params = {}) {
		return execute('DELETE_TASK_FAILED', '任务删除失败', async () => {
			const taskId = checkedId(checkedObject(params).taskId, '任务ID')
			const uid = this.userInfo.uid
			const current = await requireTask(this.db, taskId, uid)
			requireTaskDeleteRole(current.task, current.project, uid)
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

	async appendAttachments(taskId, attachments) {
		return execute('APPEND_ATTACHMENTS_FAILED', '附件保存失败', async () => {
			checkedId(taskId, '任务ID')
			const incoming = checkedAttachments(attachments)
			const uid = this.userInfo.uid
			await requireTask(this.db, taskId, uid)
			return inTransaction(this.db, uid, async transaction => {
				const { task } = await requireTask(transaction, taskId, uid)
				const current = Array.isArray(task.attachments) ? task.attachments : []
				const fileIds = new Set(current.map(item => item?.fileID))
				const additions = incoming.filter(item => {
					if (fileIds.has(item.fileID)) return false
					fileIds.add(item.fileID)
					return true
				})
				let next = current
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

	async deleteAttachment(taskId, index, item) {
		return execute('DELETE_ATTACHMENT_FAILED', '附件删除失败', async () => {
			checkedId(taskId, '任务ID')
			if (!Number.isSafeInteger(index) || index < 0) fail('PARAM_ERROR', '附件索引无效')
			const fileId = checkedObject(item).fileID
			if (typeof fileId !== 'string' || !fileId.trim()) fail('PARAM_ERROR', '附件信息不完整')
			const uid = this.userInfo.uid
			const current = await requireTask(this.db, taskId, uid)
			requireAttachment(current.task, index, fileId)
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

	async addComment(params = {}) {
		return execute('ADD_COMMENT_FAILED', '评论失败', async () => {
			const taskId = checkedId(checkedObject(params).task_id, '任务ID')
			const { content, mentioned_users: mentions } = params
			if (typeof content !== 'string' || !content.trim()) fail('PARAM_ERROR', '评论内容不能为空')
			if (content.length > 2000) fail('COMMENT_TOO_LONG', '评论内容不能超过2000字')
			if (mentions != null && (!Array.isArray(mentions) || !mentions.every(isId))) {
				fail('PARAM_ERROR', '提及用户无效')
			}
			const uid = this.userInfo.uid
			await requireTask(this.db, taskId, uid)
			const commentId = await inTransaction(this.db, uid, async transaction => {
				const { task } = await requireTask(transaction, taskId, uid)
				const data = { task_id: taskId, content, user_id: uid, create_time: Date.now() }
				if (mentions?.length) data.mentioned_users = mentions
				const result = await transaction.collection(COMMENTS).add(data)
				const preview = content.length > 30 ? `${content.slice(0, 30)}...` : content
				await writeLog(transaction, task, uid, 'comment', `评论了任务「${taskName(task)}」：${preview}`, false)
				return { projectId: task.project_id, result: result.id }
			})
			return success('评论成功', { comment_id: commentId })
		})
	},

	async deleteComment(params = {}) {
		return execute('DELETE_COMMENT_FAILED', '评论删除失败', async () => {
			const commentId = checkedId(checkedObject(params).comment_id, '评论ID')
			const uid = this.userInfo.uid
			await requireOwnedComment(this.db, commentId, uid)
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
