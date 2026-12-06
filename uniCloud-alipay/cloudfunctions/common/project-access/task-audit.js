const { isDeepStrictEqual } = require('util')

const TITLE_LIMIT = 200
const CONTENT_LIMIT = 20000
const taskFields = ['title', 'content', 'assignee', 'deadline', 'priority', 'status', 'order', 'attachments', 'group_id']
const statuses = ['未开始', '进行中', '已完成']
const priorities = ['较低', '普通', '较高', '最高']
/** 判断 key 是否为 object 的自有字段，用于区分未提交字段与显式空值。 */
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

/** 检查任务字段 fields 中的标题和描述长度，返回首个超限提示。 */
function textLengthError(fields) {
	// JQL Schema 的 maxLength 与 JavaScript 一样按 UTF-16 码元计算。
	if (typeof fields.title === 'string' && fields.title.length > TITLE_LIMIT) return `标题长度不能超过${TITLE_LIMIT}`
	if (typeof fields.content === 'string' && fields.content.length > CONTENT_LIMIT) return `任务详情长度不能超过${CONTENT_LIMIT}`
}

/** 将更新输入 input 与任务快照 task 比较，返回实际变化的可审计字段。 */
function effectiveChanges(task, input) {
	const changes = {}
	// 仅比较显式提交的字段，并将日期对象转为时间戳以消除表示差异。
	for (const field of taskFields) {
		if (!has(input, field)) continue
		const before = field === 'deadline' && task[field] instanceof Date ? task[field].getTime() : task[field]
		const after = field === 'deadline' && input[field] instanceof Date ? input[field].getTime() : input[field]
		if (!isDeepStrictEqual(before, after)) changes[field] = input[field]
	}
	return changes
}

/** 将 value 截成不超过 limit 个码元的日志摘要，缺少文本时返回 empty。 */
function preview(value, limit, empty = '无') {
	if (typeof value !== 'string' || !value) return empty
	if (value.length <= limit) return value
	let end = limit - 1
	// 截断点落在代理对中间时回退一位，避免留下半个字符。
	if (/[\uD800-\uDBFF]/.test(value[end - 1])) end--
	return `${value.slice(0, end)}…`
}

/** 从任务快照 task 取用于日志的标题，缺少标题时使用默认名称。 */
function taskName(task) {
	return preview(task.title, TITLE_LIMIT, '未命名')
}

/** 为任务快照 task 生成带标题的任务或子任务标签。 */
function taskLabel(task) {
	return `${task.parent_id ? '子任务' : '任务'}「${taskName(task)}」`
}

/** 将截止日期 value 格式化为日志日期标签，区分未设置和无法解析。 */
function dateLabel(value) {
	if (value == null || value === '') return '无'
	const date = new Date(value)
	if (Number.isNaN(date.getTime())) return '未知'
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** 通过 database 查找变更前 before 和变更后 after 的负责人昵称，并生成变更说明。 */
async function assigneeChange(database, before, after) {
	const ids = [before, after].filter(id => typeof id === 'string' && id)
	const names = new Map()
	// 至少有一个已指派的负责人时才查询昵称，并按 ID 对应变更两端。
	if (ids.length) {
		const { data } = await database.collection('uni-id-users').where({ _id: database.command.in(ids) })
			.field({ _id: true, nickname: true }).get()
		// 为已查到的用户建立昵称索引，并限制昵称在日志中的展示长度。
		for (const user of data) names.set(user._id, preview(user.nickname, 40, '未知用户'))
	}
	/** 将负责人 ID id 映射为昵称，区分未指派和无法识别的用户。 */
	const label = id => typeof id === 'string' && id ? names.get(id) ?? '未知用户' : '无'
	return `负责人：${label(before)} → ${label(after)}`
}

/** 按原任务 task 和实际变更 changes 生成日志类型及文案，database 用于查负责人昵称。 */
async function buildUpdateAudit(database, task, changes) {
	const details = []
	let action = 'update'
	let verb = '更新了'
	// 完成与重新打开使用独立的文案，其他状态转换列入普通变更明细。
	if (has(changes, 'status')) {
		if (changes.status === 2) {
			action = 'complete'
			verb = '完成了'
		} else if (task.status === 2 && changes.status === 0) {
			verb = '重新打开了'
		} else {
			details.push(`状态：${statuses[task.status] ?? '未知'} → ${statuses[changes.status] ?? '未知'}`)
		}
	}
	if (has(changes, 'title')) details.push(`标题：${taskName(task)} → ${preview(changes.title, TITLE_LIMIT)}`)
	if (has(changes, 'content')) details.push(`描述：${preview(task.content, 20)} → ${preview(changes.content, 20)}`)
	if (has(changes, 'priority')) details.push(`优先级：${priorities[task.priority] ?? '无'} → ${priorities[changes.priority] ?? '无'}`)
	if (has(changes, 'deadline')) details.push(`截止日期：${dateLabel(task.deadline)} → ${dateLabel(changes.deadline)}`)
	if (has(changes, 'assignee')) details.push(await assigneeChange(database, task.assignee, changes.assignee))
	if (has(changes, 'group_id')) details.push('分组已变更')
	if (has(changes, 'order')) details.push('排序已变更')
	if (has(changes, 'attachments')) details.push('附件已变更')
	const suffix = details.length > 1 ? `：\n${details.map(detail => `• ${detail}`).join('\n')}` : details.length ? `：${details[0]}` : ''
	return { action, detail: `${verb}${taskLabel(task)}${suffix}` }
}

/** 通过数据库或事务 database 写入任务 task 的操作日志。uid 是操作者，action 是事件类型，detail 是展示文案，linkParent 控制是否记录父任务引用。 */
function writeLog(database, task, uid, action, detail, linkParent = true) {
	return database.collection('opendb-task-logs').add({
		action_type: action,
		task_id: task._id,
		project_id: task.project_id,
		task_name: taskName(task),
		user_id: uid,
		action_detail: detail,
		...(linkParent && task.parent_id ? { parent_task_id: task.parent_id } : {}),
		create_time: Date.now()
	})
}

module.exports = { taskFields, textLengthError, effectiveChanges, buildUpdateAudit, taskName, taskLabel, writeLog }
