const { PROJECTS, isProjectMember } = require('project-access')

/** 判断 value 是否是非空字符串 ID。 */
function isId(value) {
	return typeof value === 'string' && value.trim().length > 0
}

/** 从触发器身份 userInfo 提取用户 ID，未登录时拒绝操作。 */
function requireUid(userInfo) {
	if (!isId(userInfo?.uid)) throw new Error('请先登录')
	return userInfo.uid
}

/** 确认项目 projectId 有效且用户 uid 属于该项目。 */
async function requireProjectMember(projectId, uid) {
	if (!isId(projectId)) throw new Error('分组未关联项目')
	const { data: [project] } = await uniCloud.database().collection(PROJECTS).doc(projectId).get()
	if (!isProjectMember(project, uid)) {
		throw new Error('无权操作该项目的数据')
	}
}

/** 确认写入对象 data 只包含允许字段 allowed。 */
function onlyFields(data, allowed) {
	if (!data || Reflect.ownKeys(data).some(key => !allowed.includes(key))) throw new Error('包含不可修改的字段')
}

/** 从 where 定位单个分组，确认 userInfo 中的用户属于该分组所在项目。 */
async function requireGroupMember({ userInfo, where }) {
	const uid = requireUid(userInfo)
	if (!where || Reflect.ownKeys(where).length !== 1 || !isId(where._id)) throw new Error('仅支持操作单个分组')
	const { data: [group] } = await uniCloud.database().collection('task-group').doc(where._id).get()
	if (!group) throw new Error('分组不存在或无权操作')
	await requireProjectMember(group.project_id, uid)
}

/** 阻止直接读取或统计分组，由任务查询服务统一限制访问。 */
function requireTaskReadService() {
	throw new Error('请通过任务查询服务读取分组数据')
}

module.exports = {
	trigger: {
		beforeRead: requireTaskReadService,
		beforeCount: requireTaskReadService,
		/** 固定创建分组可写字段。userInfo 提供操作者，addDataList 是要逐条校验的分组列表。 */
		async beforeCreate({ userInfo, addDataList }) {
			const uid = requireUid(userInfo)
			// 批量提交时逐条验证分组归属，防止混入无权访问的项目。
			for (const group of addDataList) {
				onlyFields(group, ['project_id', 'name', 'order', 'archived', 'archived_date', 'create_date'])
				await requireProjectMember(group.project_id, uid)
			}
		},
		/** 校验分组变更。params 包含操作者、单分组条件及更新字段，不允许改变所属项目。 */
		async beforeUpdate(params) {
			onlyFields(params.updateData, ['name', 'order', 'archived', 'archived_date'])
			await requireGroupMember(params)
		},
		beforeDelete: requireGroupMember
	}
}
