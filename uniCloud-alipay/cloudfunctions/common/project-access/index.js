const PROJECTS = 'opendb-projects'
const MAX_TASK_ATTACHMENTS = 100
const MAX_ATTACHMENT_BATCH = 9
const ATTACHMENT_TEXT_LIMITS = { name: 512, extname: 255, path: 4096 }

class AttachmentValidationError extends Error {}

// 只校验引用格式，不能据此确认文件已上传或归属当前用户。
function validAttachmentReference(value) {
	if (typeof value !== 'string' || value.length > 4096 || /[\s\u0000-\u001f\u007f\\]/u.test(value) ||
		!/^(?:cloud|https?):\/\//.test(value)) return false
	try {
		const url = new URL(value)
		return Boolean(url.hostname && !url.username && !url.password)
	} catch {
		return false
	}
}

function checkedAttachments(attachments, { initial = false } = {}) {
	const min = initial ? 0 : 1
	const max = initial ? MAX_TASK_ATTACHMENTS : MAX_ATTACHMENT_BATCH
	if (!Array.isArray(attachments) || attachments.length < min || attachments.length > max) {
		throw new AttachmentValidationError(initial
			? `初始附件必须为数组，且最多 ${max} 个`
			: `每次可追加 1 至 ${max} 个附件`)
	}
	return Array.from(attachments, item => {
		if (!item || typeof item !== 'object' || Array.isArray(item) ||
			Object.prototype.toString.call(item) !== '[object Object]') {
			throw new AttachmentValidationError('参数必须为对象')
		}
		if (!validAttachmentReference(item.fileID)) throw new AttachmentValidationError('附件文件 ID 无效')
		const url = item.url === undefined || item.url === '' ? item.fileID : item.url
		if (!validAttachmentReference(url)) throw new AttachmentValidationError('附件 URL 无效')
		const attachment = { fileID: item.fileID, url }
		for (const [field, limit] of Object.entries(ATTACHMENT_TEXT_LIMITS)) {
			if (item[field] === undefined) continue
			if (typeof item[field] !== 'string' || item[field].length > limit) {
				throw new AttachmentValidationError(`附件 ${field} 无效`)
			}
			attachment[field] = item[field]
		}
		if (item.size !== undefined) {
			if (!Number.isSafeInteger(item.size) || item.size < 0) throw new AttachmentValidationError('附件大小无效')
			attachment.size = item.size
		}
		return attachment
	})
}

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
	MAX_TASK_ATTACHMENTS,
	AttachmentValidationError,
	checkedAttachments,
	isProjectManager,
	isProjectMember,
	getProjectRole,
	hasProjectMembership,
	scopeProjectMembership,
	taskAudit: require('./task-audit')
}
