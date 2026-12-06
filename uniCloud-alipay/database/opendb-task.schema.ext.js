const { PROJECTS, isProjectMember, isProjectManager, taskAudit, checkedAttachments } = require('project-access')
const { taskFields, textLengthError, effectiveChanges, buildUpdateAudit, taskLabel, writeLog } = taskAudit
const completionFields = ['completion_uid', 'completion_date']
// 初始附件仍可随任务创建，已有任务的附件由 task-co 事务维护。
const taskUpdateFields = taskFields.filter(field => field !== 'attachments')

/** 判断 value 是否为非空字符串 ID。 */
function isId(value) {
	return typeof value === 'string' && value.trim().length > 0
}

/** 从触发器身份 userInfo 读取有效用户 ID，缺少身份时拒绝写入。 */
function requireUid(userInfo) {
	if (!isId(userInfo?.uid)) throw new Error('请先登录')
	return userInfo.uid
}

/** 从集合 collection 读取 ID 为 id 的记录，无效 ID 跳过查询。 */
async function getById(collection, id) {
	if (!isId(id)) return undefined
	const { data } = await uniCloud.database().collection(collection).doc(id).get()
	return data[0]
}

/** 读取项目 projectId 并确认用户 uid 是项目成员。 */
async function requireProjectMember(projectId, uid) {
	const project = await getById(PROJECTS, projectId)
	if (!isProjectMember(project, uid)) {
		throw new Error('无权操作该项目的数据')
	}
	return project
}

/** 仅从过滤条件 where 提取字段 field 的单一标量 ID，拒绝额外条件或查询表达式。 */
function exactId(where, field = '_id') {
	if (!where || Reflect.ownKeys(where).length !== 1) return undefined
	return Object.prototype.hasOwnProperty.call(where, field) && isId(where[field]) ? where[field] : undefined
}

/** 确认写入数据 data 的自有字段全部在白名单 allowed 中。 */
function onlyFields(data, allowed) {
	if (!data || Reflect.ownKeys(data).some(key => !allowed.includes(key))) throw new Error('包含不可修改的字段')
}

/** 检查集合 collection 中的可选引用 id 是否指向同一项目 projectId。 */
async function requireSameProject(collection, id, projectId) {
	if (id == null || id === '') return
	const row = await getById(collection, id)
	if (!row || row.project_id !== projectId) throw new Error('关联记录不属于该项目')
}

/** 允许取消指派，有负责人 assignee 时要求其属于项目 project。 */
function checkAssignee(assignee, project) {
	if (assignee == null || assignee === '') return
	if (!isProjectMember(project, assignee)) {
		throw new Error('负责人必须是项目成员')
	}
}

/** 校验用户 uid 的批量移出分组操作，where 指定原分组，updateData 只能清空分组字段。 */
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

/** 校验 fields 中的标题和任务描述长度，超限时阻止写入。 */
function validateText(fields) {
	const error = textLengthError(fields)
	if (error) throw new Error(error)
}

/** 读取任务 taskId 的审计快照，优先使用可选事务 transaction。 */
async function readTaskForAudit(taskId, transaction) {
	if (!transaction) return getById('opendb-task', taskId)
	const { data } = await transaction.collection('opendb-task').doc(taskId).get()
	return Array.isArray(data) ? data[0] : data
}

/** 阻止直接读取和统计任务，要求调用统一鉴权的任务查询服务。 */
function requireTaskReadService() {
	throw new Error('请通过任务查询服务读取任务数据')
}

module.exports = {
	trigger: {
		beforeRead: requireTaskReadService,
		beforeCount: requireTaskReadService,
		/** 创建前逐条校验任务。userInfo 提供操作者身份，addDataList 是待写入的任务列表。 */
		async beforeCreate({ userInfo, addDataList }) {
			const uid = requireUid(userInfo)
			// 批量创建中的每个任务都要独立确认项目权限、引用和字段。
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
				// 直接创建已完成任务时，由触发器填写真实完成人及时间。
				if (task.status === 2) {
					task.completion_uid = uid
					task.completion_date = Date.now()
				}
			}
		},
		/** 记录创建日志。userInfo 提供操作者，addDataList 是任务输入，result 提供写入 ID，transaction 是可选事务。 */
		async afterCreate({ userInfo, addDataList, result, transaction }) {
			const ids = result?.ids ?? [result?.id ?? result?._id]
			// 无法将返回 ID 与所有任务逐条对应时，跳过审计写入，避免错记。
			if (ids.length !== addDataList.length || ids.some(id => !id)) return
			const database = transaction ?? uniCloud.database()
			// 按创建顺序为每个任务匹配返回的 ID 并写入日志。
			for (const [index, task] of addDataList.entries()) {
				await writeLog(database, { ...task, _id: ids[index] }, userInfo.uid, 'create', `创建了${taskLabel(task)}`)
			}
		},
		/** 校验任务更新。userInfo 是操作者，where 是目标条件，updateData 是写入字段，triggerContext 保存审计快照，transaction 是可选事务。 */
		async beforeUpdate({ userInfo, where, updateData, triggerContext, transaction }) {
			const uid = requireUid(userInfo)
			onlyFields(updateData, [...taskUpdateFields, ...completionFields])
			validateText(updateData)
			const taskId = exactId(where)
			// 不能精确定位单个任务时，仅允许把指定分组中的任务批量移出。
			if (!taskId) return checkUngroup(where, updateData, uid)
			const task = await readTaskForAudit(taskId, transaction)
			const project = await requireProjectMember(task?.project_id, uid)
			const changes = effectiveChanges(task, updateData)
			await requireSameProject('task-group', changes.group_id, task.project_id)
			checkAssignee(changes.assignee, project)
			// 实际状态变更时，由服务端写入或清空完成信息。
			if ('status' in changes) {
				updateData.completion_uid = updateData.status === 2 ? uid : null
				updateData.completion_date = updateData.status === 2 ? Date.now() : null
			} else if ('status' in updateData) {
				// 重复提交原状态时丢弃附带的完成信息，保留已记录的审计值。
				for (const field of completionFields) delete updateData[field]
			} else if (completionFields.some(field => field in updateData)) {
				// 禁止脱离状态转换单独修改完成信息。
				throw new Error('完成人和完成时间由系统维护')
			}
			if (Object.keys(changes).length) {
				// 有实际变更时只回写变更字段，避免覆盖其他请求刚更新的字段。
				for (const field of taskUpdateFields) if (!Object.prototype.hasOwnProperty.call(changes, field)) delete updateData[field]
			}
			triggerContext.oldTask = task
			triggerContext.changes = changes
		},
		/** 记录更新日志。userInfo 提供操作者，result 是写入结果，triggerContext 提供请求私有快照，transaction 是可选事务。 */
		async afterUpdate({ userInfo, result, triggerContext, transaction }) {
			const { oldTask, changes } = triggerContext
			// 仅为已确认写入且确有字段变化的单任务操作生成日志。
			if (result?.updated !== 1 || !changes || !Object.keys(changes).length) return
			const database = uniCloud.database()
			const { action, detail } = await buildUpdateAudit(database, oldTask, changes)
			// clientDB 直接调用没有事务，云端 JQL 事务则复用其原生事务对象。
			await writeLog(transaction ?? database, oldTask, userInfo.uid, action, detail)
		},
		/** 校验删除权限。userInfo 提供操作者，where 定位单个任务，triggerContext 携带删除前快照。 */
		async beforeDelete({ userInfo, where, triggerContext }) {
			const uid = requireUid(userInfo)
			const task = await getById('opendb-task', exactId(where))
			const project = await requireProjectMember(task?.project_id, uid)
			// 项目成员身份之外，还需具备任务负责人或项目管理员角色。
			if (task.assignee !== uid && !isProjectManager(project, uid)) {
				throw new Error('只有项目管理员或任务负责人可以删除任务')
			}
			triggerContext.oldTask = task
		},
		/** 记录删除日志。userInfo 提供操作者，result 确认删除数量，triggerContext 提供原任务，transaction 是可选事务。 */
		async afterDelete({ userInfo, result, triggerContext, transaction }) {
			const task = triggerContext.oldTask
			if (result?.deleted !== 1 || !task) return
			await writeLog(transaction ?? uniCloud.database(), task, userInfo.uid, 'delete', `删除了${taskLabel(task)}`)
		}
	}
}
