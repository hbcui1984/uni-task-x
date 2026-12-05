const { isDeepStrictEqual } = require('util')

const TITLE_LIMIT = 200
const CONTENT_LIMIT = 20000
const taskFields = ['title', 'content', 'assignee', 'deadline', 'priority', 'status', 'order', 'attachments', 'group_id']
const statuses = ['未开始', '进行中', '已完成']
const priorities = ['较低', '普通', '较高', '最高']
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

function textLengthError(fields) {
	// JQL Schema 的 maxLength 与 JavaScript 一样按 UTF-16 码元计算。
	if (typeof fields.title === 'string' && fields.title.length > TITLE_LIMIT) return `标题长度不能超过${TITLE_LIMIT}`
	if (typeof fields.content === 'string' && fields.content.length > CONTENT_LIMIT) return `任务详情长度不能超过${CONTENT_LIMIT}`
}

function effectiveChanges(task, input) {
	const changes = {}
	for (const field of taskFields) {
		if (!has(input, field)) continue
		const before = field === 'deadline' && task[field] instanceof Date ? task[field].getTime() : task[field]
		const after = field === 'deadline' && input[field] instanceof Date ? input[field].getTime() : input[field]
		if (!isDeepStrictEqual(before, after)) changes[field] = input[field]
	}
	return changes
}

function preview(value, limit, empty = '无') {
	if (typeof value !== 'string' || !value) return empty
	if (value.length <= limit) return value
	let end = limit - 1
	if (/[\uD800-\uDBFF]/.test(value[end - 1])) end--
	return `${value.slice(0, end)}…`
}

function taskName(task) {
	return preview(task.title, TITLE_LIMIT, '未命名')
}

function taskLabel(task) {
	return `${task.parent_id ? '子任务' : '任务'}「${taskName(task)}」`
}

function dateLabel(value) {
	if (value == null || value === '') return '无'
	const date = new Date(value)
	if (Number.isNaN(date.getTime())) return '未知'
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

async function assigneeChange(database, before, after) {
	const ids = [before, after].filter(id => typeof id === 'string' && id)
	const names = new Map()
	if (ids.length) {
		const { data } = await database.collection('uni-id-users').where({ _id: database.command.in(ids) })
			.field({ _id: true, nickname: true }).get()
		for (const user of data) names.set(user._id, preview(user.nickname, 40, '未知用户'))
	}
	const label = id => typeof id === 'string' && id ? names.get(id) ?? '未知用户' : '无'
	return `负责人：${label(before)} → ${label(after)}`
}

async function buildUpdateAudit(database, task, changes) {
	const details = []
	let action = 'update'
	let verb = '更新了'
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
