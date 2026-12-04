function isId(value) {
	return typeof value === 'string' && value.trim().length > 0
}

function requireUid(userInfo) {
	if (!isId(userInfo?.uid)) throw new Error('请先登录')
	return userInfo.uid
}

async function requireProjectMember(projectId, uid) {
	if (!isId(projectId)) throw new Error('分组未关联项目')
	const { data: [project] } = await uniCloud.database().collection('opendb-projects').doc(projectId).get()
	if (![project?.managers, project?.members].some(list => Array.isArray(list) && list.includes(uid))) {
		throw new Error('无权操作该项目的数据')
	}
}

function onlyFields(data, allowed) {
	if (!data || Reflect.ownKeys(data).some(key => !allowed.includes(key))) throw new Error('包含不可修改的字段')
}

async function requireGroupMember({ userInfo, where }) {
	const uid = requireUid(userInfo)
	if (!where || Reflect.ownKeys(where).length !== 1 || !isId(where._id)) throw new Error('仅支持操作单个分组')
	const { data: [group] } = await uniCloud.database().collection('task-group').doc(where._id).get()
	if (!group) throw new Error('分组不存在或无权操作')
	await requireProjectMember(group.project_id, uid)
}

function requireTaskReadService() {
	throw new Error('请通过任务查询服务读取分组数据')
}

module.exports = {
	trigger: {
		beforeRead: requireTaskReadService,
		beforeCount: requireTaskReadService,
		async beforeCreate({ userInfo, addDataList }) {
			const uid = requireUid(userInfo)
			for (const group of addDataList) {
				onlyFields(group, ['project_id', 'name', 'order', 'archived', 'archived_date', 'create_date'])
				await requireProjectMember(group.project_id, uid)
			}
		},
		async beforeUpdate(params) {
			onlyFields(params.updateData, ['name', 'order', 'archived', 'archived_date'])
			await requireGroupMember(params)
		},
		beforeDelete: requireGroupMember
	}
}
