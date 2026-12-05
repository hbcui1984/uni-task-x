const PROJECTS = 'opendb-projects'

function isUid(uid) {
	return typeof uid === 'string' && uid.trim().length > 0
}

function isProjectManager(project, uid) {
	return isUid(uid) && Array.isArray(project?.managers) && project.managers.includes(uid)
}

function getProjectRole(project, uid) {
	if (isProjectManager(project, uid)) return 'manager'
	if (isUid(uid) && Array.isArray(project?.members) && project.members.includes(uid)) return 'member'
	return ''
}

function isProjectMember(project, uid) {
	return getProjectRole(project, uid) !== ''
}

function projectMembership(cmd, uid, alias) {
	if (!isUid(uid)) throw new TypeError('项目成员查询需要有效的用户 ID')
	const prefix = alias ? `${alias}.` : ''
	return cmd.or(
		{ [`${prefix}managers`]: cmd.all([uid]) },
		{ [`${prefix}members`]: cmd.all([uid]) }
	)
}

async function hasProjectMembership(database, uid, projectId) {
	const cmd = database.command
	const membership = projectMembership(cmd, uid)
	const where = projectId === undefined ? membership : cmd.and({ _id: projectId }, membership)
	const { data } = await database.collection(PROJECTS).where(where).field({ _id: true }).limit(1).get()
	return data.length > 0
}

function scopeProjectMembership(query, cmd, uid, alias, projectField = 'project_id') {
	return query.lookup({ from: PROJECTS, localField: projectField, foreignField: '_id', as: alias })
		.unwind(`$${alias}`)
		// 联表也可能命中数组引用，必须复核实际的标量项目 ID。
		.match(cmd.expr(cmd.aggregate.eq([`$${projectField}`, `$${alias}._id`])))
		.match(projectMembership(cmd, uid, alias))
}

module.exports = {
	PROJECTS,
	isProjectManager,
	isProjectMember,
	getProjectRole,
	hasProjectMembership,
	scopeProjectMembership,
	taskAudit: require('./task-audit')
}
