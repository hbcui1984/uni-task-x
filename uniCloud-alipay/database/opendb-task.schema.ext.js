const taskFields = ['title', 'content', 'assignee', 'deadline', 'priority', 'status', 'order', 'attachments', 'group_id']
const completionFields = ['completion_uid', 'completion_date']
const statuses = ['未开始', '进行中', '已完成']
const priorities = ['较低', '普通', '较高', '最高']

function isId(value) {
	return typeof value === 'string' && value.trim().length > 0
}

function requireUid(userInfo) {
	if (!isId(userInfo?.uid)) throw new Error('请先登录')
	return userInfo.uid
}

function hasUid(list, uid) {
	return Array.isArray(list) && list.includes(uid)
}

async function getById(collection, id) {
	if (!isId(id)) return undefined
	const { data } = await uniCloud.database().collection(collection).doc(id).get()
	return data[0]
}

async function requireProjectMember(projectId, uid) {
	const project = await getById('opendb-projects', projectId)
	if (!project || (!hasUid(project.managers, uid) && !hasUid(project.members, uid))) {
		throw new Error('无权操作该项目的数据')
	}
	return project
}

function exactId(where, field = '_id') {
	if (!where || Reflect.ownKeys(where).length !== 1) return undefined
	return Object.prototype.hasOwnProperty.call(where, field) && isId(where[field]) ? where[field] : undefined
}

function onlyFields(data, allowed) {
	if (!data || Reflect.ownKeys(data).some(key => !allowed.includes(key))) throw new Error('包含不可修改的字段')
}

async function requireSameProject(collection, id, projectId) {
	if (id == null || id === '') return
	const row = await getById(collection, id)
	if (!row || row.project_id !== projectId) throw new Error('关联记录不属于该项目')
}

function checkAssignee(assignee, project) {
	if (assignee == null || assignee === '') return
	if (!hasUid(project.managers, assignee) && !hasUid(project.members, assignee)) {
		throw new Error('负责人必须是项目成员')
	}
}

async function checkUngroup(where, updateData, uid) {
	const groupId = exactId(where, 'group_id')
	if (!groupId || updateData.group_id !== '' || Object.keys(updateData).length !== 1) {
		throw new Error('批量更新仅支持将指定分组的任务移至未分组')
	}
	const group = await getById('task-group', groupId)
	if (!group) throw new Error('分组不存在或无权操作')
	await requireProjectMember(group.project_id, uid)
	// 存量数据可能已有错误关联。有跨项目记录时拒绝整批更新。
	const db = uniCloud.database()
	const { data } = await db.collection('opendb-task')
		.where({ group_id: groupId, project_id: db.command.neq(group.project_id) })
		.limit(1).get()
	if (data.length) throw new Error('分组存在跨项目的任务关联，无法批量更新')
}

function writeLog(task, uid, type, detail) {
	return uniCloud.database().collection('opendb-task-logs').add({
		action_type: type,
		task_id: task._id,
		project_id: task.project_id,
		task_name: task.title,
		user_id: uid,
		action_detail: detail,
		...(task.parent_id ? { parent_task_id: task.parent_id } : {}),
		create_time: Date.now()
	})
}

function taskLabel(task) {
	return `${task.parent_id ? '子任务' : '任务'}「${task.title}」`
}

function excerpt(value) {
	if (!value) return '无'
	return value.length > 20 ? `${value.slice(0, 20)}...` : value
}

function dateLabel(value) {
	if (!value) return '无'
	const date = new Date(value)
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

async function assigneeChange(before, after) {
	const ids = [before, after].filter(Boolean)
	const db = uniCloud.database()
	const { data } = await db.collection('uni-id-users').where({ _id: db.command.in(ids) })
		.field({ _id: true, nickname: true }).get()
	const names = new Map(data.map(user => [user._id, user.nickname || '未知用户']))
	return `负责人：${names.get(before) || '无'} → ${names.get(after) || '无'}`
}

async function updateLog(task, updateData, uid) {
	const name = `任务「${task.title}」`
	const changes = []
	let action = 'update'
	let verb = '更新了'
	const changed = field => Object.prototype.hasOwnProperty.call(updateData, field) && updateData[field] !== task[field]
	if (changed('status')) {
		if (updateData.status === 2) {
			action = 'complete'
			verb = '完成了'
		} else if (task.status === 2 && updateData.status === 0) {
			verb = '重新打开了'
		} else {
			changes.push(`状态：${statuses[task.status] || '未知'} → ${statuses[updateData.status] || '未知'}`)
		}
	}
	if (changed('title')) changes.push(`标题：${task.title || '无'} → ${updateData.title}`)
	if (changed('content')) changes.push(`描述：${excerpt(task.content)} → ${excerpt(updateData.content)}`)
	if (changed('priority')) changes.push(`优先级：${priorities[task.priority] || '无'} → ${priorities[updateData.priority] || '无'}`)
	if (changed('deadline')) changes.push(`截止日期：${dateLabel(task.deadline)} → ${dateLabel(updateData.deadline)}`)
	if (changed('assignee')) changes.push(await assigneeChange(task.assignee, updateData.assignee))
	if (changed('group_id')) changes.push('分组已变更')
	const suffix = changes.length === 1 ? `：${changes[0]}` : changes.length > 1 ? `：\n${changes.map(change => `• ${change}`).join('\n')}` : ''
	await writeLog(task, uid, action, `${verb}${name}${suffix}`)
}

function requireTaskReadService() {
	throw new Error('请通过任务查询服务读取任务数据')
}

module.exports = {
	trigger: {
		beforeRead: requireTaskReadService,
		beforeCount: requireTaskReadService,
		async beforeCreate({ userInfo, addDataList }) {
			const uid = requireUid(userInfo)
			for (const task of addDataList) {
				onlyFields(task, [...taskFields, 'project_id', 'parent_id', 'create_date'])
				const project = await requireProjectMember(task.project_id, uid)
				await requireSameProject('opendb-task', task.parent_id, task.project_id)
				await requireSameProject('task-group', task.group_id, task.project_id)
				checkAssignee(task.assignee, project)
				if (task.status === 2) {
					task.completion_uid = uid
					task.completion_date = Date.now()
				}
			}
		},
		async afterCreate({ userInfo, addDataList, result }) {
			const ids = result?.ids ?? [result?.id ?? result?._id]
			if (ids.length !== addDataList.length || ids.some(id => !id)) return
			for (const [index, task] of addDataList.entries()) {
				await writeLog({ ...task, _id: ids[index] }, userInfo.uid, 'create', `创建了${taskLabel(task)}`)
			}
		},
		async beforeUpdate({ userInfo, where, updateData, triggerContext }) {
			const uid = requireUid(userInfo)
			onlyFields(updateData, [...taskFields, ...completionFields])
			const taskId = exactId(where)
			if (!taskId) return checkUngroup(where, updateData, uid)
			const task = await getById('opendb-task', taskId)
			const project = await requireProjectMember(task?.project_id, uid)
			await requireSameProject('task-group', updateData.group_id, task.project_id)
			checkAssignee(updateData.assignee, project)
			if ('status' in updateData) {
				if (task.status === updateData.status) throw new Error('任务状态异常，请刷新查看')
				updateData.completion_uid = updateData.status === 2 ? uid : null
				updateData.completion_date = updateData.status === 2 ? Date.now() : null
			} else if (completionFields.some(field => field in updateData)) {
				throw new Error('完成人和完成时间由系统维护')
			}
			triggerContext.oldTask = task
		},
		async afterUpdate({ userInfo, updateData, result, triggerContext }) {
			if (result?.updated !== 1 || !triggerContext.oldTask) return
			await updateLog(triggerContext.oldTask, updateData, userInfo.uid)
		},
		async beforeDelete({ userInfo, where, triggerContext }) {
			const uid = requireUid(userInfo)
			const task = await getById('opendb-task', exactId(where))
			const project = await requireProjectMember(task?.project_id, uid)
			if (task.assignee !== uid && !hasUid(project.managers, uid)) {
				throw new Error('只有项目管理员或任务负责人可以删除任务')
			}
			triggerContext.oldTask = task
		},
		async afterDelete({ userInfo, result, triggerContext }) {
			const task = triggerContext.oldTask
			if (result?.deleted !== 1 || !task) return
			await writeLog(task, userInfo.uid, 'delete', `删除了${taskLabel(task)}`)
		}
	}
}
