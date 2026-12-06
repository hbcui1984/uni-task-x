const uniIdCommon = require('uni-id-common')
const { hasProjectMembership, scopeProjectMembership } = require('project-access')

const TASKS = 'opendb-task'
const LOGS = 'opendb-task-logs'
const TOKEN_ERRORS = new Set([
	'TOKEN_EXPIRED', 'uni-id-token-expired', 'uni-id-check-token-failed',
	'uni-id-account-not-exists', 'uni-id-account-banned', 'uni-id-account-auditing',
	'uni-id-account-audit-failed', 'uni-id-account-closed'
])

/** 判断 value 是否为长度受限的非空字符串 ID。 */
function isId(value) {
	return typeof value === 'string' && value.length <= 256 && value.trim().length > 0
}

/** 解析正整数输入 value，未提供时使用 fallback，无效值返回空。 */
function positiveInt(value, fallback) {
	if (value === undefined || value === null || value === '') return fallback
	const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
	return Number.isSafeInteger(number) && number > 0 ? number : null
}

/** 从 params 读取页码与每页大小，限制查询条数和数据库偏移范围。 */
function pagination(params) {
	const page = positiveInt(params.page, 1)
	const size = positiveInt(params.page_size, 20)
	if (page === null || size === null) return null
	const limit = Math.min(size, 1000)
	const skip = (page - 1) * limit
	return skip <= 2147483647 ? { skip, limit } : null
}

/** 使用命令 cmd 将日志聚合 query 限定为任务 taskId 及其子任务的动态。 */
function scopeTaskLogs(query, cmd, taskId) {
	const $ = cmd.aggregate
	const target = $.literal(taskId)
	// 用日志的任务 ID 查旧子任务，避免先取一批子任务 ID 导致历史被截断。
	return query.lookup({ from: TASKS, localField: 'task_id', foreignField: '_id', as: 'log_task' })
		.addFields({ log_task: $.arrayElemAt(['$log_task', 0]) })
		// 优先匹配任务或显式父任务引用，旧日志缺少父引用时才按任务文档回溯同项目父任务。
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

/** 从 db 分页读取 uid 可见的日志。filter 是查询条件，paging 是分页窗口，taskId 可限定任务动态。 */
async function readLogs(db, uid, filter, paging, taskId) {
	const cmd = db.command
	const $ = cmd.aggregate
	/** 为分页行和总数分别生成带项目鉴权及可选任务过滤的聚合。 */
	const scoped = () => {
		// 直接关联每条日志的项目，列表和总数不受项目查询默认条数影响。
		const query = scopeProjectMembership(db.collection(LOGS).aggregate().match(filter), cmd, uid, 'log_project')
		return taskId ? scopeTaskLogs(query, cmd, taskId) : query
	}
	// 保留注销用户的评论事件，展示时隐藏其原评论描述。
	const projection = {
		_id: 1, task_id: 1, project_id: 1, action_type: 1, create_time: 1,
		action_detail: $.cond({
			if: $.and([$.eq(['$action_type', 'comment']), $.eq([$.arrayElemAt(['$log_user.status', 0]), 4])]),
			then: '已注销用户发表了评论', else: '$action_detail'
		}),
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

/** 将异常 error 记录在云端，向调用者返回通用错误提示 message。 */
function queryError(error, message) {
	console.error('[task-logs-co]', message, error)
	return { code: -1, message }
}

module.exports = {
	/** 验证客户端登录态，为日志查询保存认证用户和数据库句柄。 */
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
		// 对外沿用已知会话错误码，其他无效身份统一使用凭证错误。
		if (payload?.errCode || !isId(payload?.uid)) {
			const errCode = TOKEN_ERRORS.has(payload?.errCode) ? payload.errCode : 'TOKEN_INVALID'
			throw { errCode, errMsg: '登录状态无效，请重新登录' }
		}
		this.uid = payload.uid
		this.db = uniCloud.database()
	},

	/** 分页读取当前用户可见的动态，params 支持按项目、操作者和页码条件筛选。 */
	async getAllLogs(params = {}) {
		if (!params || typeof params !== 'object' || Array.isArray(params)) {
			return { code: -1, message: '查询参数必须为对象' }
		}
		const filter = {}
		// 逐一应用显式提供的项目与操作者条件，空值表示不筛选。
		for (const key of ['project_id', 'user_id']) {
			const value = params[key]
			if (value === undefined || value === null || value === '') continue
			if (!isId(value)) return { code: -1, message: '筛选 ID 无效' }
			filter[key] = value
		}
		const paging = pagination(params)
		if (!paging) return { code: -1, message: '分页参数无效或超出范围' }
		try {
			// 区分指定项目无权访问与跨项目视图中用户尚未加入任何项目。
			if (!await hasProjectMembership(this.db, this.uid, filter.project_id)) {
				if (filter.project_id) return { code: 403, message: '无权访问该项目' }
				return { code: 0, data: { list: [], total: 0, has_projects: false } }
			}
			const data = await readLogs(this.db, this.uid, filter, paging)
			// 指定项目的读取结束后再查成员身份，以应对查询期间的撤权。
			if (filter.project_id && !await hasProjectMembership(this.db, this.uid, filter.project_id)) {
				return { code: 403, message: '无权访问该项目' }
			}
			return { code: 0, data: { ...data, has_projects: true } }
		} catch (error) {
			return queryError(error, '获取动态列表失败')
		}
	},

	/** 分页读取任务及其子任务的动态，params 提供任务 ID、页码和每页大小。 */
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
			// 以任务文档确定项目，缺失任务和无权访问使用同一个结果。
			if (!isId(projectId) || !await hasProjectMembership(this.db, this.uid, projectId)) {
				return { code: 403, message: '无权访问该任务' }
			}
			const logs = await readLogs(this.db, this.uid, { project_id: projectId }, paging, taskId)
			if (!await hasProjectMembership(this.db, this.uid, projectId)) return { code: 403, message: '无权访问该任务' }
			return { code: 0, data: logs }
		} catch (error) {
			return queryError(error, '获取任务日志失败')
		}
	}
}
