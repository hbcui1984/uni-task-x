/** 拒绝直接写入项目名册或设置，要求使用项目服务。 */
async function serverOnly() {
	throw new Error('请通过项目服务操作成员和项目设置')
}

/** 从更新条件 where 提取项目 ID，仅接受带当前管理员 uid 等值约束的单项目查询。 */
function exactProjectFilter(where, uid) {
	// JQL 字符串中的 && 在支付宝云转换为 native command，两个等值条件须同时保留。
	const and = where?.lastCmd?.toJSON?.().$and
	// 原生命令表示需先验证两个条件的形状，再还原成相同的等值检查。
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

/** 判断对象 object 的唯一自有属性是否为 key。 */
function isSingleKey(object, key) {
	return object && typeof object === 'object' && Reflect.ownKeys(object).length === 1 &&
		Object.prototype.hasOwnProperty.call(object, key)
}

/** 仅允许项目管理员更新有效邀请码。userInfo 提供登录身份，where 指定目标项目及管理员，updateData 提供邀请码和有效期。 */
async function updateInvite({ userInfo, where, updateData }) {
	const uid = userInfo?.uid
	if (typeof uid !== 'string' || !uid) return serverOnly()
	const projectId = exactProjectFilter(where, uid)
	if (!projectId) return serverOnly()
	// 邀请码与有效期必须成对写入，防止借此更新其他项目属性。
	if (!updateData || Reflect.ownKeys(updateData).length !== 2 ||
		typeof updateData.invite_code !== 'string' || !/^[A-Z0-9]{6}$/.test(updateData.invite_code) ||
		!Number.isSafeInteger(updateData.invite_code_expires) || updateData.invite_code_expires <= Date.now()) {
		throw new Error('仅可更新有效的邀请码和过期时间')
	}
	const { data: [project] } = await uniCloud.database().collection('opendb-projects').doc(projectId)
		.field({ managers: true }).get()
	// 查询条件只是作用范围，实际权限仍取决于项目文档中的管理员名单。
	if (!Array.isArray(project?.managers) || !project.managers.includes(uid)) {
		throw new Error('仅项目管理员可生成邀请码')
	}
}

module.exports = {
	trigger: {
		beforeCreate: serverOnly,
		beforeUpdate: updateInvite,
		beforeDelete: serverOnly
	}
}
