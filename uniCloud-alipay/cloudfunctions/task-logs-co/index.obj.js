const uniIdCommon = require('uni-id-common')

const PROJECTS = 'opendb-projects'
const TASKS = 'opendb-task'
const LOGS = 'opendb-task-logs'
const TOKEN_ERRORS = new Set([
	'TOKEN_EXPIRED', 'uni-id-token-expired', 'uni-id-check-token-failed',
	'uni-id-account-not-exists', 'uni-id-account-banned', 'uni-id-account-auditing',
	'uni-id-account-audit-failed', 'uni-id-account-closed'
])

function isId(value) {
	return typeof value === 'string' && value.length <= 256 && value.trim().length > 0
}

function positiveInt(value, fallback) {
	if (value === undefined || value === null || value === '') return fallback
	const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
	return Number.isSafeInteger(number) && number > 0 ? number : null
}

function pagination(params) {
	const page = positiveInt(params.page, 1)
	const size = positiveInt(params.page_size, 20)
	if (page === null || size === null) return null
	const limit = Math.min(size, 1000)
	const skip = (page - 1) * limit
	return skip <= 2147483647 ? { skip, limit } : null
}

function projectMembership(cmd, uid, path = '') {
	return cmd.or(
		{ [`${path}managers`]: cmd.all([uid]) },
		{ [`${path}members`]: cmd.all([uid]) }
	)
}

async function hasProject(db, uid, projectId) {
	const cmd = db.command
	const membership = projectMembership(cmd, uid)
	const where = projectId ? cmd.and({ _id: projectId }, membership) : membership
	const { data } = await db.collection(PROJECTS).where(where).field({ _id: true }).limit(1).get()
	return data.length > 0
}

function scopeTaskLogs(query, cmd, taskId) {
	const $ = cmd.aggregate
	const target = $.literal(taskId)
	// 用日志的任务 ID 查旧子任务，避免先取一批子任务 ID 导致历史被截断。
	return query.lookup({ from: TASKS, localField: 'task_id', foreignField: '_id', as: 'log_task' })
		.addFields({ log_task: $.arrayElemAt(['$log_task', 0]) })
		.match(cmd.expr($.or([
			$.eq(['$task_id', target]),
			$.eq(['$parent_task_id', target]),
			$.and([
				$.eq([$.ifNull(['$parent_task_id', '']), '']),
				$.eq(['$task_id', '$log_task._id']),
				$.eq(['$log_task.parent_id', target]),
				$.eq(['$log_task.project_id', '$project_id'])
			])
		])))
}

async function readLogs(db, uid, filter, paging, taskId) {
	const cmd = db.command
	const $ = cmd.aggregate
	const scoped = () => {
		// 直接关联每条日志的项目，列表和总数不受项目查询默认条数影响。
		const query = db.collection(LOGS).aggregate().match(filter)
			.lookup({ from: PROJECTS, localField: 'project_id', foreignField: '_id', as: 'log_project' })
			.unwind('$log_project')
			.match(cmd.expr($.eq(['$project_id', '$log_project._id'])))
			.match(projectMembership(cmd, uid, 'log_project.'))
		return taskId ? scopeTaskLogs(query, cmd, taskId) : query
	}
	const projection = {
		_id: 1, task_id: 1, project_id: 1, action_type: 1, action_detail: 1, create_time: 1,
		user_nickname: $.ifNull([$.arrayElemAt(['$log_user.nickname', 0]), '未知用户'])
	}
	if (!taskId) projection.project_name = $.ifNull(['$log_project.name', '未知项目'])
	const [rows, count] = await Promise.all([
		scoped().sort({ create_time: -1, _id: -1 }).skip(paging.skip).limit(paging.limit)
			.lookup({ from: 'uni-id-users', localField: 'user_id', foreignField: '_id', as: 'log_user' })
			.project(projection).end(),
		scoped().group({ _id: null, total: $.sum(1) }).end()
	])
	return { list: rows.data, total: count.data[0]?.total ?? 0 }
}

function queryError(error, message) {
	console.error('[task-logs-co]', message, error)
	return { code: -1, message }
}

module.exports = {
	async _before() {
		const token = this.getUniIdToken()
		if (!token) throw { errCode: 'TOKEN_INVALID', errMsg: '缺少token' }
		let payload
		try {
			const auth = uniIdCommon.createInstance({ clientInfo: this.getClientInfo() })
			payload = await auth.checkToken(token)
		} catch (error) {
			console.error('[task-logs-co] 登录校验失败', error)
			throw { errCode: 'AUTH_FAILED', errMsg: '登录校验失败，请稍后重试' }
		}
		if (payload?.errCode || !isId(payload?.uid)) {
			const errCode = TOKEN_ERRORS.has(payload?.errCode) ? payload.errCode : 'TOKEN_INVALID'
			throw { errCode, errMsg: '登录状态无效，请重新登录' }
		}
		this.uid = payload.uid
		this.db = uniCloud.database()
	},

	async getAllLogs(params = {}) {
		if (!params || typeof params !== 'object' || Array.isArray(params)) {
			return { code: -1, message: '查询参数必须为对象' }
		}
		const filter = {}
		for (const key of ['project_id', 'user_id']) {
			const value = params[key]
			if (value === undefined || value === null || value === '') continue
			if (!isId(value)) return { code: -1, message: '筛选 ID 无效' }
			filter[key] = value
		}
		const paging = pagination(params)
		if (!paging) return { code: -1, message: '分页参数无效或超出范围' }
		try {
			if (!await hasProject(this.db, this.uid, filter.project_id)) {
				if (filter.project_id) return { code: 403, message: '无权访问该项目' }
				return { code: 0, data: { list: [], total: 0, has_projects: false } }
			}
			const data = await readLogs(this.db, this.uid, filter, paging)
			if (filter.project_id && !await hasProject(this.db, this.uid, filter.project_id)) {
				return { code: 403, message: '无权访问该项目' }
			}
			return { code: 0, data: { ...data, has_projects: true } }
		} catch (error) {
			return queryError(error, '获取动态列表失败')
		}
	},

	async getTaskLogs(params = {}) {
		if (!params || typeof params !== 'object' || Array.isArray(params) || !isId(params.task_id)) {
			return { code: -1, message: '任务 ID 无效' }
		}
		const taskId = params.task_id
		const paging = pagination(params)
		if (!paging) return { code: -1, message: '分页参数无效或超出范围' }
		try {
			const { data } = await this.db.collection(TASKS).doc(taskId).field({ project_id: true }).get()
			const projectId = data[0]?.project_id
			if (!isId(projectId) || !await hasProject(this.db, this.uid, projectId)) {
				return { code: 403, message: '无权访问该任务' }
			}
			const logs = await readLogs(this.db, this.uid, { project_id: projectId }, paging, taskId)
			if (!await hasProject(this.db, this.uid, projectId)) return { code: 403, message: '无权访问该任务' }
			return { code: 0, data: logs }
		} catch (error) {
			return queryError(error, '获取任务日志失败')
		}
	}
}
