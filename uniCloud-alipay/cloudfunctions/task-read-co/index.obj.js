const uniIdCommon = require('uni-id-common')
const { hasProjectMembership, scopeProjectMembership } = require('project-access')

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

/** 判断 value 是否是长度受限的非空字符串 ID。 */
function isId(value) {
	return typeof value === 'string' && value.length <= 256 && value.trim().length > 0
}

/** 校验单个 ID value，key 用于标明发生错误的查询参数。 */
function checkedId(value, key) {
	if (!isId(value)) throw new ParameterError(`${key} 无效`)
	return value
}

/** 校验并去重 ID 数组 value，key 用于标明发生错误的查询参数。 */
function checkedIds(value, key) {
	if (!Array.isArray(value) || value.length > MAX_IDS) {
		throw new ParameterError(`${key} 必须是最多 ${MAX_IDS} 项的 ID 数组`)
	}
	const ids = new Set()
	// 每个元素都要校验，重复的有效 ID 只需查询一次。
	for (const id of value) ids.add(checkedId(id, key))
	return [...ids]
}

/** 确认查询选项 params 是对象，拒绝数组及标量。 */
function checkedOptions(params) {
	if (Object.prototype.toString.call(params) !== '[object Object]') {
		throw new ParameterError('查询参数必须为对象')
	}
}

/** 检查 params 中由 keys 指定的可选开关，传入时必须为布尔值。 */
function checkBooleans(params, keys) {
	// 允许省略开关，拒绝会被误判为真的字符串等值。
	for (const key of keys) {
		if (params[key] !== undefined && typeof params[key] !== 'boolean') {
			throw new ParameterError(`${key} 必须是布尔值`)
		}
	}
}

/** 检查 value 是否是 min 至 max 范围内的安全整数，key 用于错误提示。 */
function checkedInt(value, min, max, key) {
	if (!Number.isSafeInteger(value) || value < min || value > max) {
		throw new ParameterError(`${key} 超出有效范围`)
	}
	return value
}

/** 将请求数量 value 校验为正整数并限制在单次查询上限内。 */
function readLimit(value = DEFAULT_LIMIT) {
	return Math.min(checkedInt(value, 1, Number.MAX_SAFE_INTEGER, 'limit'), MAX_LIMIT)
}

/** 执行查询回调 work，意外失败时记录服务端异常并返回提示 errMsg。 */
async function execute(errMsg, work) {
	try {
		return await work()
	} catch (error) {
		if (error instanceof ParameterError) return { errCode: 'PARAM_ERROR', errMsg: error.message }
		console.error('[task-read-co]', errMsg, error)
		return { errCode: 'QUERY_FAILED', errMsg }
	}
}

/** 组装查询结果 data，仅在已计算总数 total 时附带该字段。 */
function success(data, total) {
	return total === undefined ? { errCode: 0, data } : { errCode: 0, data, total }
}

/** 在 db 的 collection 集合中为用户 uid 建立可见数据查询，filter 和 projectId 可进一步缩小范围。 */
function scopedQuery(db, uid, collection, filter, projectId) {
	const cmd = db.command
	let query = db.collection(collection).aggregate()
	if (filter) query = query.match(filter)
	if (projectId !== undefined) query = query.match({ project_id: projectId })
	// 单项目与跨项目查询都在分页或汇总前校验实际项目的标量 ID 和当前成员关系。
	return scopeProjectMembership(query, cmd, uid, 'read_project')
}

/** 使用命令 cmd 根据 params 生成任务筛选条件，uid 用于筛选当前用户负责的任务。 */
function taskFilter(cmd, params, uid) {
	const fields = {}
	let empty = false
	// 为各类 ID 列表配置包含条件，显式空列表表示无匹配数据。
	for (const [key, field] of [['ids', '_id'], ['parentIds', 'parent_id'], ['groupIds', 'group_id']]) {
		if (params[key] === undefined) continue
		const ids = checkedIds(params[key], key)
		if (ids.length) fields[field] = cmd.in(ids)
		else empty = true
	}
	if (params.assignee !== undefined) fields.assignee = checkedId(params.assignee, 'assignee')
	// 查看自己负责的任务时，以已认证用户为准。
	if (params.mine) fields.assignee = uid
	if (params.priority !== undefined) fields.priority = checkedInt(params.priority, 0, 3, 'priority')
	// 同时指定已完成状态和仅看未完成时，直接标记为空结果。
	if (params.status !== undefined) {
		fields.status = checkedInt(params.status, 0, 2, 'status')
		if (params.openOnly && fields.status === 2) empty = true
	} else if (params.openOnly) {
		fields.status = cmd.neq(2)
	}
	const hasFields = Object.keys(fields).length > 0
	if (!params.rootsOnly) return { empty, filter: hasFields ? fields : null }
	// 顶层任务兼容父任务字段缺失、空字符串和空值三种历史写法。
	const roots = cmd.or({ parent_id: cmd.exists(false) }, { parent_id: '' }, { parent_id: null })
	return { empty, filter: hasFields ? cmd.and(fields, roots) : roots }
}

/** 在聚合 query 中按用户引用字段 field 关联用户资料。 */
function joinUser(query, field) {
	return query.lookup({ from: USERS, localField: field, foreignField: '_id', as: field })
}

/** 执行任务聚合 query，joinUsers 控制是否关联负责人和完成人的基本资料。 */
function taskRows(query, joinUsers) {
	const fields = { ...TASK_FIELDS }
	if (joinUsers) {
		// 两个用户关联均只暴露 ID 和昵称，避免返回完整用户文档。
		for (const field of ['assignee', 'completion_uid']) {
			query = joinUser(query, field)
			delete fields[field]
			fields[`${field}._id`] = 1
			fields[`${field}.nickname`] = 1
		}
	}
	return query.project(fields).end()
}

/** 执行分组聚合 query，includeTaskCounts 开启时使用命令 cmd 关联组内任务总数。 */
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

/** 使用 db 统计用户 uid 在项目 projectId 可见的子任务，按 parentIds 中的父任务和状态分组。 */
async function childCounts(db, uid, projectId, parentIds) {
	const cmd = db.command
	const $ = cmd.aggregate
	const counts = []
	// 按父任务 ID 分批聚合，单批最多返回每个父任务的三种状态计数。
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

/** 从 db 按时间顺序读取用户 uid 有权查看的任务 taskId 评论。 */
async function readComments(db, uid, taskId) {
	const cmd = db.command
	const $ = cmd.aggregate
	const comments = []
	// 逐页读取并在每页联表确认访问权限，直到读到不足一页的结果。
	for (let offset = 0; ; offset += MAX_LIMIT) {
		const scoped = db.collection(COMMENTS).aggregate().match({ task_id: taskId })
			.lookup({ from: TASKS, localField: 'task_id', foreignField: '_id', as: 'read_task' })
			.unwind('$read_task')
			.match(cmd.expr($.eq(['$task_id', '$read_task._id'])))
		const query = scopeProjectMembership(scoped, cmd, uid, 'read_project', 'read_task.project_id')
			.addFields({ create_date: $.ifNull(['$create_date', '$create_time']) })
		// 隐藏已注销账号的评论，排序时兼容两种历史时间字段。
		const { data } = await joinUser(query, 'user_id').match({ 'user_id.status': cmd.neq(4) })
			.sort({ create_date: 1, _id: 1 }).skip(offset).limit(MAX_LIMIT).project({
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
	/** 验证登录态，为后续查询保存认证身份和当前数据库句柄。 */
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
		// 已知会话错误沿用原错误码，其他异常登录态统一提示重新登录。
		if (payload?.errCode || !isId(payload?.uid)) {
			const errCode = TOKEN_ERRORS.has(payload?.errCode) ? payload.errCode : 'TOKEN_INVALID'
			throw { errCode, errMsg: '登录状态无效，请重新登录' }
		}
		this.uid = payload.uid
		this.db = uniCloud.database()
	},

	/** 读取可见任务。params 提供项目、筛选、排序、分页及关联用户和统计开关。 */
	async queryTasks(params = {}) {
		// 先解析查询组合，再用同一权限范围分别取任务与可选总数。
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
			// 明确无匹配条件时跳过查库，并按请求返回零条计数。
			if (empty) {
				return success([], includeTotal ? 0 : undefined)
			}
			/** 创建新的任务聚合，供行数据与总数独立追加阶段。 */
			const scoped = () => scopedQuery(db, uid, TASKS, filter, projectId)
			const $ = db.command.aggregate
			const [rows, count] = await Promise.all([
				taskRows(scoped().sort(SORTS.get(sort)).skip(offset).limit(limit), joinUsers),
				includeTotal ? scoped().group({ _id: null, total: $.sum(1) }).limit(1).end() : null
			])
			// 单项目列表与统计分别完成后再检查权限，避免返回读取期间已撤权的数据。
			if (includeTotal && projectId !== undefined && !await hasProjectMembership(db, uid, projectId)) return success([], 0)
			const data = rows.data.map(task => ({ ...task, group_id: typeof task.group_id === 'string' ? task.group_id : '' }))
			return success(data, includeTotal ? count.data[0]?.total ?? 0 : undefined)
		})
	},

	/** 读取可见分组。params 提供项目、分组 ID、归档状态、数量上限和任务统计开关。 */
	async queryGroups(params = {}) {
		// 按归档状态选择排序方式，必要时同时读取组内任务数。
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
			// 活跃分组包括未写归档标记的旧记录。
			if (archived !== undefined) filter.archived = archived ? true : db.command.neq(true)
			const sort = archived === true ? { archived_date: -1, _id: -1 } : { order: 1, _id: 1 }
			const query = scopedQuery(db, uid, GROUPS, Object.keys(filter).length ? filter : null, projectId)
				.sort(sort).limit(limit)
			const { data } = await groupRows(query, db.command, includeTaskCounts)
			return success(data)
		})
	},

	/** 按父任务和状态统计子任务，params 提供项目 ID 和待统计的父任务 ID 列表。 */
	async countTaskChildren(params) {
		// 跨批次统计后复核权限，防止返回撤权前已累积的部分计数。
		return execute('统计子任务失败', async () => {
			checkedOptions(params)
			const projectId = checkedId(params.projectId, 'projectId')
			const parentIds = checkedIds(params.parentIds, 'parentIds')
			const { db, uid } = this
			if (!parentIds.length) return success([])
			const counts = await childCounts(db, uid, projectId, parentIds)
			if (parentIds.length > CHILD_BATCH_SIZE && !await hasProjectMembership(db, uid, projectId)) return success([])
			return success(counts)
		})
	},

	/** 读取任务 taskId 的可见评论，按时间顺序返回。 */
	async getComments(taskId) {
		return execute('读取评论失败', async () => {
			checkedId(taskId, 'taskId')
			return success(await readComments(this.db, this.uid, taskId))
		})
	}
}
