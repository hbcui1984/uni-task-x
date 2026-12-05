const { PROJECTS, isProjectMember, isProjectManager, taskAudit, checkedAttachments } = require('project-access')
const { taskFields, textLengthError, effectiveChanges, buildUpdateAudit, taskLabel, writeLog } = taskAudit
const completionFields = ['completion_uid', 'completion_date']
// 初始附件仍可随任务创建，已有任务的附件由 task-co 事务维护。
const taskUpdateFields = taskFields.filter(field => field !== 'attachments')

function isId(value) {
	return typeof value === 'string' && value.trim().length > 0
}

function requireUid(userInfo) {
	if (!isId(userInfo?.uid)) throw new Error('请先登录')
	return userInfo.uid
}

async function getById(collection, id) {
	if (!isId(id)) return undefined
	const { data } = await uniCloud.database().collection(collection).doc(id).get()
	return data[0]
}

async function requireProjectMember(projectId, uid) {
	const project = await getById(PROJECTS, projectId)
	if (!isProjectMember(project, uid)) {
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
	if (!isProjectMember(project, assignee)) {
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

function validateText(fields) {
	const error = textLengthError(fields)
	if (error) throw new Error(error)
}

async function readTaskForAudit(taskId, transaction) {
	if (!transaction) return getById('opendb-task', taskId)
	const { data } = await transaction.collection('opendb-task').doc(taskId).get()
	return Array.isArray(data) ? data[0] : data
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
				validateText(task)
				if (Object.prototype.hasOwnProperty.call(task, 'attachments')) {
					task.attachments = checkedAttachments(task.attachments, { initial: true })
				}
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
		async afterCreate({ userInfo, addDataList, result, transaction }) {
			const ids = result?.ids ?? [result?.id ?? result?._id]
			if (ids.length !== addDataList.length || ids.some(id => !id)) return
			const database = transaction ?? uniCloud.database()
			for (const [index, task] of addDataList.entries()) {
				await writeLog(database, { ...task, _id: ids[index] }, userInfo.uid, 'create', `创建了${taskLabel(task)}`)
			}
		},
		async beforeUpdate({ userInfo, where, updateData, triggerContext, transaction }) {
			const uid = requireUid(userInfo)
			onlyFields(updateData, [...taskUpdateFields, ...completionFields])
			validateText(updateData)
			const taskId = exactId(where)
			if (!taskId) return checkUngroup(where, updateData, uid)
			const task = await readTaskForAudit(taskId, transaction)
			const project = await requireProjectMember(task?.project_id, uid)
			const changes = effectiveChanges(task, updateData)
			await requireSameProject('task-group', changes.group_id, task.project_id)
			checkAssignee(changes.assignee, project)
			if ('status' in changes) {
				updateData.completion_uid = updateData.status === 2 ? uid : null
				updateData.completion_date = updateData.status === 2 ? Date.now() : null
			} else if ('status' in updateData) {
				for (const field of completionFields) delete updateData[field]
			} else if (completionFields.some(field => field in updateData)) {
				throw new Error('完成人和完成时间由系统维护')
			}
			if (Object.keys(changes).length) {
				// 有实际变更时只回写变更字段，避免覆盖其他请求刚更新的字段。
				for (const field of taskUpdateFields) if (!Object.prototype.hasOwnProperty.call(changes, field)) delete updateData[field]
			}
			triggerContext.oldTask = task
			triggerContext.changes = changes
		},
		async afterUpdate({ userInfo, result, triggerContext, transaction }) {
			const { oldTask, changes } = triggerContext
			if (result?.updated !== 1 || !changes || !Object.keys(changes).length) return
			const database = uniCloud.database()
			const { action, detail } = await buildUpdateAudit(database, oldTask, changes)
			// clientDB 直接调用没有事务，云端 JQL 事务则复用其原生事务对象。
			await writeLog(transaction ?? database, oldTask, userInfo.uid, action, detail)
		},
		async beforeDelete({ userInfo, where, triggerContext }) {
			const uid = requireUid(userInfo)
			const task = await getById('opendb-task', exactId(where))
			const project = await requireProjectMember(task?.project_id, uid)
			if (task.assignee !== uid && !isProjectManager(project, uid)) {
				throw new Error('只有项目管理员或任务负责人可以删除任务')
			}
			triggerContext.oldTask = task
		},
		async afterDelete({ userInfo, result, triggerContext, transaction }) {
			const task = triggerContext.oldTask
			if (result?.deleted !== 1 || !task) return
			await writeLog(transaction ?? uniCloud.database(), task, userInfo.uid, 'delete', `删除了${taskLabel(task)}`)
		}
	}
}
