async function serverOnly() {
	throw new Error('请通过项目服务操作成员和项目设置')
}

function exactProjectFilter(where, uid) {
	// JQL 字符串中的 && 在支付宝云转换为 native command，两个等值条件须同时保留。
	const and = where?.lastCmd?.toJSON?.().$and
	if (Array.isArray(and) && and.length === 2) {
		const [project, manager] = and
		if (!isSingleKey(project, '_id') || !isSingleKey(manager, 'managers') ||
			!isSingleKey(project._id, '$eq') || !isSingleKey(manager.managers, '$eq')) return
		where = { _id: project._id.$eq, managers: manager.managers.$eq }
	}
	if (where && Reflect.ownKeys(where).length === 2 && typeof where._id === 'string' && where._id && where.managers === uid) {
		return where._id
	}
}

function isSingleKey(object, key) {
	return object && typeof object === 'object' && Reflect.ownKeys(object).length === 1 &&
		Object.prototype.hasOwnProperty.call(object, key)
}

async function updateInvite({ userInfo, where, updateData }) {
	const uid = userInfo?.uid
	if (typeof uid !== 'string' || !uid) return serverOnly()
	const projectId = exactProjectFilter(where, uid)
	if (!projectId) return serverOnly()
	if (!updateData || Reflect.ownKeys(updateData).length !== 2 ||
		typeof updateData.invite_code !== 'string' || !/^[A-Z0-9]{6}$/.test(updateData.invite_code) ||
		!Number.isSafeInteger(updateData.invite_code_expires) || updateData.invite_code_expires <= Date.now()) {
		throw new Error('仅可更新有效的邀请码和过期时间')
	}
	const { data: [project] } = await uniCloud.database().collection('opendb-projects').doc(projectId)
		.field({ managers: true }).get()
	if (!Array.isArray(project?.managers) || !project.managers.includes(uid)) {
		throw new Error('仅项目管理员可生成邀请码')
	}
}

module.exports = {
	trigger: {
		async beforeCreate({ userInfo, addDataList }) {
			const uid = userInfo?.uid
			if (typeof uid !== 'string' || !uid.trim()) throw new Error('请先登录')
			for (const project of addDataList) {
				const allowed = ['name', 'description', 'cover', 'archived']
				if (Reflect.ownKeys(project).some(key => !allowed.includes(key))) {
					throw new Error('包含不可设置的项目字段')
				}
				project.managers = [uid]
				project.members = []
				project.archived = false
			}
		},
		beforeUpdate: updateInvite,
		beforeDelete: serverOnly
	}
}
