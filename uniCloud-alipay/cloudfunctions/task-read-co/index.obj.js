const uniIdCommon = require('uni-id-common')

const PROJECTS = 'opendb-projects'
const TASKS = 'opendb-task'
const GROUPS = 'task-group'
const COMMENTS = 'task-comments'
const USERS = 'uni-id-users'
const DEFAULT_LIMIT = 100
const MAX_LIMIT = 1000
const MAX_IDS = 1000
const CHILD_BATCH_SIZE = 300
const MAX_OFFSET = 2147483647

const TOKEN_ERRORS = new Set([
	'TOKEN_EXPIRED', 'uni-id-token-expired', 'uni-id-check-token-failed',
	'uni-id-account-not-exists', 'uni-id-account-banned', 'uni-id-account-auditing',
	'uni-id-account-audit-failed', 'uni-id-account-closed'
])
const TASK_FIELDS = {
	_id: 1, project_id: 1, parent_id: 1, group_id: 1, title: 1, content: 1, assignee: 1,
	deadline: 1, priority: 1, order: 1, status: 1, completion_uid: 1, completion_date: 1, create_date: 1,
	'attachments.url': 1, 'attachments.fileID': 1, 'attachments.path': 1,
	'attachments.name': 1, 'attachments.extname': 1, 'attachments.size': 1
}
const GROUP_FIELDS = { _id: 1, project_id: 1, name: 1, order: 1, archived: 1, archived_date: 1, create_date: 1 }
const SORTS = new Map([
	['order', { order: 1, _id: 1 }],
	['deadline', { deadline: 1, _id: 1 }],
	['completed', { completion_date: -1, create_date: -1, _id: -1 }],
	['created', { create_date: 1, _id: 1 }],
	['groupCompleted', { completion_date: -1, _id: -1 }]
])

class ParameterError extends Error {}

function isId(value) {
	return typeof value === 'string' && value.length <= 256 && value.trim().length > 0
}

function checkedId(value, key) {
	if (!isId(value)) throw new ParameterError(`${key} 无效`)
	return value
}

function checkedIds(value, key) {
	if (!Array.isArray(value) || value.length > MAX_IDS) {
		throw new ParameterError(`${key} 必须是最多 ${MAX_IDS} 项的 ID 数组`)
	}
	const ids = new Set()
	for (const id of value) ids.add(checkedId(id, key))
	return [...ids]
}

function checkedOptions(params) {
	if (Object.prototype.toString.call(params) !== '[object Object]') {
		throw new ParameterError('查询参数必须为对象')
	}
}

function checkBooleans(params, keys) {
	for (const key of keys) {
		if (params[key] !== undefined && typeof params[key] !== 'boolean') {
			throw new ParameterError(`${key} 必须是布尔值`)
		}
	}
}

function checkedInt(value, min, max, key) {
	if (!Number.isSafeInteger(value) || value < min || value > max) {
		throw new ParameterError(`${key} 超出有效范围`)
	}
	return value
}

function readLimit(value = DEFAULT_LIMIT) {
	return Math.min(checkedInt(value, 1, Number.MAX_SAFE_INTEGER, 'limit'), MAX_LIMIT)
}

async function execute(errMsg, work) {
	try {
		return await work()
	} catch (error) {
		if (error instanceof ParameterError) return { errCode: 'PARAM_ERROR', errMsg: error.message }
		console.error('[task-read-co]', errMsg, error)
		return { errCode: 'QUERY_FAILED', errMsg }
	}
}

function success(data, total) {
	return total === undefined ? { errCode: 0, data } : { errCode: 0, data, total }
}

function membership(cmd, uid, prefix = '') {
	return cmd.or(
		{ [`${prefix}managers`]: cmd.all([uid]) },
		{ [`${prefix}members`]: cmd.all([uid]) }
	)
}

async function hasProject(db, uid, projectId) {
	const cmd = db.command
	const { data } = await db.collection(PROJECTS)
		.where(cmd.and({ _id: projectId }, membership(cmd, uid)))
		.field({ _id: true }).limit(1).get()
	return data.length > 0
}

function scopeProject(query, cmd, uid, projectField = 'project_id') {
	return query.lookup({ from: PROJECTS, localField: projectField, foreignField: '_id', as: 'read_project' })
		.unwind('$read_project')
		.match(cmd.expr(cmd.aggregate.eq([`$${projectField}`, '$read_project._id'])))
		.match(membership(cmd, uid, 'read_project.'))
}

function scopedQuery(db, uid, collection, filter, projectId) {
	const cmd = db.command
	let query = db.collection(collection).aggregate()
	if (filter) query = query.match(filter)
	if (projectId !== undefined) query = query.match({ project_id: projectId })
	// 单项目与跨项目查询都在分页或汇总前校验实际项目的标量 ID 和当前成员关系。
	return scopeProject(query, cmd, uid)
}

function taskFilter(cmd, params, uid) {
	const fields = {}
	let empty = false
	for (const [key, field] of [['ids', '_id'], ['parentIds', 'parent_id'], ['groupIds', 'group_id']]) {
		if (params[key] === undefined) continue
		const ids = checkedIds(params[key], key)
		if (ids.length) fields[field] = cmd.in(ids)
		else empty = true
	}
	if (params.assignee !== undefined) fields.assignee = checkedId(params.assignee, 'assignee')
	if (params.mine) fields.assignee = uid
	if (params.priority !== undefined) fields.priority = checkedInt(params.priority, 0, 3, 'priority')
	if (params.status !== undefined) {
		fields.status = checkedInt(params.status, 0, 2, 'status')
		if (params.openOnly && fields.status === 2) empty = true
	} else if (params.openOnly) {
		fields.status = cmd.neq(2)
	}
	const hasFields = Object.keys(fields).length > 0
	if (!params.rootsOnly) return { empty, filter: hasFields ? fields : null }
	const roots = cmd.or({ parent_id: cmd.exists(false) }, { parent_id: '' }, { parent_id: null })
	return { empty, filter: hasFields ? cmd.and(fields, roots) : roots }
}

function joinUser(query, field) {
	return query.lookup({ from: USERS, localField: field, foreignField: '_id', as: field })
}

function taskRows(query, joinUsers) {
	const fields = { ...TASK_FIELDS }
	if (joinUsers) {
		for (const field of ['assignee', 'completion_uid']) {
			query = joinUser(query, field)
			delete fields[field]
			fields[`${field}._id`] = 1
			fields[`${field}.nickname`] = 1
		}
	}
	return query.project(fields).end()
}

function groupRows(query, cmd, includeTaskCounts) {
	if (!includeTaskCounts) return query.project(GROUP_FIELDS).end()
	const $ = cmd.aggregate
	// 分组 ID 与项目 ID 同时匹配。只关联计数结果，避免加载组内全部任务。
	const counts = $.pipeline().match(cmd.expr($.and([
		$.eq(['$group_id', '$$groupId']), $.eq(['$project_id', '$$projectId'])
	]))).group({ _id: null, total: $.sum(1) }).done()
	return query.lookup({
		from: TASKS, let: { groupId: '$_id', projectId: '$project_id' }, pipeline: counts, as: 'read_count'
	}).project({
		...GROUP_FIELDS,
		taskCount: $.ifNull([$.arrayElemAt(['$read_count.total', 0]), 0])
	}).end()
}

async function childCounts(db, uid, projectId, parentIds) {
	const cmd = db.command
	const $ = cmd.aggregate
	const counts = []
	for (let start = 0; start < parentIds.length; start += CHILD_BATCH_SIZE) {
		const batch = parentIds.slice(start, start + CHILD_BATCH_SIZE)
		const { data } = await scopedQuery(db, uid, TASKS, { parent_id: cmd.in(batch) }, projectId)
			.match(cmd.expr($.in(['$parent_id', $.literal(batch)])))
			.group({
				_id: { parent_id: '$parent_id', status: $.cond({ if: $.in(['$status', [0, 1, 2]]), then: '$status', else: 0 }) },
				total: $.sum(1)
			})
			.lookup({ from: TASKS, localField: '_id.parent_id', foreignField: '_id', as: 'read_parent' })
			.unwind('$read_parent')
			.match(cmd.expr($.eq(['$read_parent.project_id', $.literal(projectId)])))
			.sort({ '_id.parent_id': 1, '_id.status': 1 })
			.limit(batch.length * 3)
			.project({ _id: 0, parent_id: '$_id.parent_id', status: '$_id.status', total: 1 }).end()
		counts.push(...data)
	}
	return counts
}

async function readComments(db, uid, taskId) {
	const cmd = db.command
	const $ = cmd.aggregate
	const comments = []
	for (let offset = 0; ; offset += MAX_LIMIT) {
		const scoped = db.collection(COMMENTS).aggregate().match({ task_id: taskId })
			.lookup({ from: TASKS, localField: 'task_id', foreignField: '_id', as: 'read_task' })
			.unwind('$read_task')
			.match(cmd.expr($.eq(['$task_id', '$read_task._id'])))
		const query = scopeProject(scoped, cmd, uid, 'read_task.project_id')
			.addFields({ create_date: $.ifNull(['$create_date', '$create_time']) })
			.sort({ create_date: 1, _id: 1 }).skip(offset).limit(MAX_LIMIT)
		const { data } = await joinUser(query, 'user_id').project({
			_id: 1, task_id: 1, content: 1, 'user_id._id': 1, 'user_id.nickname': 1, create_date: 1
		}).end()
		comments.push(...data)
		if (data.length < MAX_LIMIT) {
			if (offset === 0) return comments
			// 后续页可能在撤权后变为空，返回前复核，避免带回先前已缓冲的页。
			const { data: tasks } = await scopedQuery(db, uid, TASKS, { _id: taskId })
				.limit(1).project({ _id: 1 }).end()
			return tasks.length ? comments : []
		}
	}
}

module.exports = {
	async _before() {
		const token = this.getUniIdToken()
		if (typeof token !== 'string' || !token) throw { errCode: 'TOKEN_INVALID', errMsg: '请先登录' }
		let payload
		try {
			const auth = uniIdCommon.createInstance({ clientInfo: this.getClientInfo() })
			payload = await auth.checkToken(token)
		} catch (error) {
			console.error('[task-read-co] 登录校验失败', error)
			throw { errCode: 'AUTH_FAILED', errMsg: '登录校验失败，请稍后重试' }
		}
		if (payload?.errCode || !isId(payload?.uid)) {
			const errCode = TOKEN_ERRORS.has(payload?.errCode) ? payload.errCode : 'TOKEN_INVALID'
			throw { errCode, errMsg: '登录状态无效，请重新登录' }
		}
		this.uid = payload.uid
		this.db = uniCloud.database()
	},

	async queryTasks(params = {}) {
		return execute('读取任务失败', async () => {
			checkedOptions(params)
			checkBooleans(params, ['rootsOnly', 'openOnly', 'mine', 'includeTotal', 'joinUsers'])
			const { db, uid } = this
			const { projectId, sort = 'order', offset = 0, includeTotal, joinUsers } = params
			if (projectId !== undefined) checkedId(projectId, 'projectId')
			if (!SORTS.has(sort)) throw new ParameterError('sort 无效')
			checkedInt(offset, 0, MAX_OFFSET, 'offset')
			const limit = readLimit(params.limit)
			const { empty, filter } = taskFilter(db.command, params, uid)
			if (empty) {
				return success([], includeTotal ? 0 : undefined)
			}
			const scoped = () => scopedQuery(db, uid, TASKS, filter, projectId)
			const $ = db.command.aggregate
			const [rows, count] = await Promise.all([
				taskRows(scoped().sort(SORTS.get(sort)).skip(offset).limit(limit), joinUsers),
				includeTotal ? scoped().group({ _id: null, total: $.sum(1) }).limit(1).end() : null
			])
			if (includeTotal && projectId !== undefined && !await hasProject(db, uid, projectId)) return success([], 0)
			const data = rows.data.map(task => ({ ...task, group_id: typeof task.group_id === 'string' ? task.group_id : '' }))
			return success(data, includeTotal ? count.data[0]?.total ?? 0 : undefined)
		})
	},

	async queryGroups(params = {}) {
		return execute('读取分组失败', async () => {
			checkedOptions(params)
			checkBooleans(params, ['archived', 'includeTaskCounts'])
			const { db, uid } = this
			const { projectId, archived, includeTaskCounts } = params
			if (projectId !== undefined) checkedId(projectId, 'projectId')
			const limit = readLimit(params.limit)
			const ids = params.ids === undefined ? null : checkedIds(params.ids, 'ids')
			if (ids?.length === 0) return success([])
			const filter = {}
			if (ids) filter._id = db.command.in(ids)
			if (archived !== undefined) filter.archived = archived ? true : db.command.neq(true)
			const sort = archived === true ? { archived_date: -1, _id: -1 } : { order: 1, _id: 1 }
			const query = scopedQuery(db, uid, GROUPS, Object.keys(filter).length ? filter : null, projectId)
				.sort(sort).limit(limit)
			const { data } = await groupRows(query, db.command, includeTaskCounts)
			return success(data)
		})
	},

	async countTaskChildren(params) {
		return execute('统计子任务失败', async () => {
			checkedOptions(params)
			const projectId = checkedId(params.projectId, 'projectId')
			const parentIds = checkedIds(params.parentIds, 'parentIds')
			const { db, uid } = this
			if (!parentIds.length) return success([])
			const counts = await childCounts(db, uid, projectId, parentIds)
			if (parentIds.length > CHILD_BATCH_SIZE && !await hasProject(db, uid, projectId)) return success([])
			return success(counts)
		})
	},

	async getComments(taskId) {
		return execute('读取评论失败', async () => {
			checkedId(taskId, 'taskId')
			return success(await readComments(this.db, this.uid, taskId))
		})
	}
}
