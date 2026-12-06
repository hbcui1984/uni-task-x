/**
 * project-co 云对象
 *
 * 功能说明：
 * - 项目管理相关的后端接口
 * - 提供项目成员管理、权限控制、项目增删改查等功能
 *
 * 主要方法：
 * - getAllUsersWithMemberStatus: 获取所有用户及项目成员状态（成员管理页面用）
 * - getMembersList: 获取项目成员列表
 * - updateProject: 更新项目信息
 * - deleteProject: 删除项目及关联数据
 * - toggleArchive: 归档/取消归档项目
 * - addMember: 添加项目成员
 * - removeMember: 移除项目成员
 * - toggleManager: 设置/取消管理员权限
 *
 * 权限说明：
 * - 所有接口需要登录（通过 _before 钩子验证 token）
 * - 部分接口需要项目成员权限（checkIsMember）
 * - 部分接口需要项目管理员权限（checkIsManager）
 *
 * @module project-co
 * @see https://uniapp.dcloud.net.cn/uniCloud/cloud-obj
 */
const uniIdCommon = require('uni-id-common')
const { isProjectManager, isProjectMember, getProjectRole } = require('project-access')

const db = uniCloud.database()
const dbCmd = db.command
const USERS = 'uni-id-users'
const PROJECTS = 'opendb-projects'
const activeStatus = dbCmd.or([{ status: 0 }, { status: dbCmd.exists(false) }])

/** 在名册事务中执行 work。errCode 和 errMsg 用于返回事务执行异常时的业务错误。 */
async function withRosterTransaction(work, errCode, errMsg) {
	let transaction
	try {
		transaction = await db.startTransaction()
		const result = await work(transaction)
		// 业务失败也要回滚，包括在校验期间写入的账号名册版本。
		if (result.errCode === 0) await transaction.commit()
		else await transaction.rollback()
		return result
	} catch (error) {
		if (transaction) {
			try { await transaction.rollback() } catch (_) { /* 事务可能已结束 */ }
		}
		return { errCode, errMsg }
	}
}

/** 在事务 transaction 中校验账号 uid 仍可用，并写入名册版本以协调与注销的并发操作。 */
async function lockActiveUser(transaction, uid) {
	const ref = transaction.collection(USERS).doc(uid)
	const { data } = await ref.get()
	const user = Array.isArray(data) ? data[0] : data
	// 兼容没有状态字段的旧账号，其余非正常状态不可加入名册。
	if (!user || (user.status !== undefined && user.status !== 0)) return false
	// 与注销写同一文档，使并发创建或授予角色产生写冲突。
	const result = await ref.update({ project_roster_revision: dbCmd.inc(1) })
	if (result.updated !== 1) throw new Error('未确认用户文档写入')
	return true
}

/** 在 transaction 中调整项目 projectId 的名册。uid 是操作者，userId 是目标账号，operation 指定添加、提升或降级。 */
async function writeRoster(transaction, projectId, uid, userId, operation) {
	if (!await lockActiveUser(transaction, userId)) return { errCode: 'USER_UNAVAILABLE', errMsg: '该账号不可用' }
	const ref = transaction.collection(PROJECTS).doc(projectId)
	const { data } = await ref.get()
	const project = Array.isArray(data) ? data[0] : data
	// 以事务读到的名册复核操作者权限，并阻止重复添加现有成员。
	if (!isProjectManager(project, uid)) return { errCode: 'PERMISSION_DENIED', errMsg: '仅项目管理员可执行此操作' }
	if (operation === 'add' && isProjectMember(project, userId)) {
		return { errCode: 'ALREADY_MEMBER', errMsg: '该用户已经是项目成员' }
	}
	const managers = Array.isArray(project.managers) ? project.managers : []
	const members = Array.isArray(project.members) ? project.members : []
	const changes = {}
	// 提升时从成员名单转入管理员名单，降级时做反向调整。
	if (operation === 'promote') {
		if (!managers.includes(userId)) changes.managers = dbCmd.addToSet(userId)
		if (members.includes(userId)) changes.members = dbCmd.pull(userId)
	} else {
		// 普通成员名单缺失时直接初始化，降级时同步撤下原管理员角色。
		if (!members.includes(userId)) changes.members = Array.isArray(project.members) ? dbCmd.addToSet(userId) : dbCmd.set([userId])
		if (operation === 'demote' && managers.includes(userId)) changes.managers = dbCmd.pull(userId)
	}
	if (Object.keys(changes).length && (await ref.update(changes)).updated !== 1) throw new Error('未确认项目名册写入')
	return { errCode: 0, errMsg: { add: '成员添加成功', promote: '已设为管理员', demote: '已取消管理员权限' }[operation] }
}

const INVITE_ATTEMPT_LIMIT = 8
const INVITE_WINDOW_MS = 15 * 60 * 1000
const inviteProjectFields = {
	_id: true, name: true, description: true, archived: true,
	managers: true, members: true, invite_code_expires: true
}

/** 统一返回邀请码不可用的结果。 */
function invalidInvite() {
	return { errCode: 'INVITE_INVALID', errMsg: '邀请码无效或已过期' }
}

/** 将受邀项目 project 的可公开字段及调用者角色 role 整理成返回结果。 */
function inviteResult(project, role) {
	const data = { _id: project._id, name: project.name, role }
	if (typeof project.description === 'string') data.description = project.description
	return { errCode: 0, data }
}

/** 用标准化后的邀请码 code 构造未归档项目的匹配条件。 */
function activeInvite(code) {
	return { invite_code: code, archived: dbCmd.in([false, null]) }
}

/** 查找邀请码 code 唯一匹配的有效项目，无法确认时返回空结果。 */
async function findInviteProject(code) {
	const { data } = await db.collection('opendb-projects').where({
		...activeInvite(code), invite_code_expires: dbCmd.gt(Date.now())
	}).field(inviteProjectFields).limit(2).get()
	// 同时有效的重码不可用于选择项目。
	if (data.length !== 1) return null
	const project = data[0]
	// 复核返回文档的关键字段和有效期，避免使用异常或刚过期的记录。
	if (typeof project._id !== 'string' || !project._id || typeof project.name !== 'string') return null
	if (project.archived != null && project.archived !== false) return null
	if (!Number.isSafeInteger(project.invite_code_expires) || project.invite_code_expires <= Date.now()) return null
	return project
}

/** 为用户 uid 扣减一次邀请码尝试额度，需要时创建或重置计数窗口。 */
async function consumeInviteAttempt(uid) {
	// 独立服务端集合，使用 uid 作为唯一 _id，两个邀请码接口共用额度。
	const limits = db.collection('project-invite-rate-limits')
	const now = Date.now()
	/** 仅在当前窗口有效且仍有额度时原子递增计数。 */
	const consume = async () => {
		const { updated } = await limits.where({
			_id: uid, window_end: dbCmd.gt(now), attempts: dbCmd.lt(INVITE_ATTEMPT_LIMIT)
		}).update({ attempts: dbCmd.inc(1) })
		return updated === 1
	}
	if (await consume()) return true

	const nextWindow = { window_end: now + INVITE_WINDOW_MS, attempts: 1 }
	/** 读取当前用户的计数窗口，用于判断是否应创建或重置。 */
	const readBucket = async () => {
		const { data } = await limits.doc(uid).field({ window_end: true, attempts: true }).get()
		return data[0]
	}
	let bucket = await readBucket()
	if (!bucket) {
		try {
			const { id } = await limits.add({ _id: uid, ...nextWindow })
			if (id === uid) return true
			throw new Error('未确认邀请码额度写入')
		} catch (e) {
			// 首次请求并发插入时，只有一个请求能创建该 _id，其他请求继续原子扣减。
			bucket = await readBucket()
			if (!bucket) throw e
		}
	}
	// 旧窗口到期后仅允许首个命中旧记录的请求重置，活跃窗口用尽则直接拒绝。
	if (bucket.window_end <= now) {
		const { updated } = await limits.where({ _id: uid, window_end: dbCmd.lte(now) }).update(nextWindow)
		if (updated === 1) return true
	} else if (bucket.attempts >= INVITE_ATTEMPT_LIMIT) {
		return false
	}
	return consume()
}

/** 为账号 uid 兑现邀请码 code，将其加入最初匹配的项目 project。 */
async function joinInviteProject(project, code, uid) {
	const agg = dbCmd.aggregate
	// 支付宝云 SDK 会把 JavaScript Date 序列化为字符串，需在数据库内构造日期。
	const now = agg.subtract(['$$NOW', agg.dateFromString({ dateString: '1970-01-01T00:00:00.000Z' })])
	let current = project
	// 条件写入失配后复核邀请码与角色，仅在旧名单被并发初始化时重试。
	while (true) {
		const membersAreNull = current.members === null
		// 使用 transaction 在同一事务中确认账号有效，按邀请码和项目的当前状态条件写入。
		const result = await withRosterTransaction(async transaction => {
			if (!await lockActiveUser(transaction, uid)) return invalidInvite()
			const { updated } = await transaction.collection(PROJECTS).where(dbCmd.and([
				{
					...activeInvite(code),
					_id: project._id,
					invite_code_expires: project.invite_code_expires,
					managers: dbCmd.nin([uid]),
					members: membersAreNull ? dbCmd.eq(null) : dbCmd.nin([uid])
				},
				// 由数据库在执行更新时比较时间，避免请求在传输中才过期。
				dbCmd.expr(agg.gt(['$invite_code_expires', now]))
			])).updateAndReturn({ members: membersAreNull ? dbCmd.set([uid]) : dbCmd.addToSet(uid) })
			if (updated !== 0 && updated !== 1) throw new Error('未确认项目成员写入')
			return { errCode: 0, updated }
		}, 'INVITE_UNAVAILABLE', '邀请码服务暂不可用，请稍后再试')
		if (result.errCode) return result
		if (result.updated === 1) return inviteResult(current, 'member')

		current = await findInviteProject(code)
		if (!current || current._id !== project._id || current.invite_code_expires !== project.invite_code_expires) {
			return invalidInvite()
		}
		const role = getProjectRole(current, uid)
		if (role) return inviteResult(current, role)
		// 仅在其他账号先初始化了旧的 null 名单时再尝试追加一次。
		if (!membersAreNull || !Array.isArray(current.members)) return invalidInvite()
	}
}

/** 为用户 uid 处理原始邀请码 rawCode，join 决定仅预览还是尝试加入。 */
async function useInvite(uid, rawCode, join) {
	if (typeof uid !== 'string' || !uid.trim()) throw { errCode: 'TOKEN_INVALID', errMsg: '无效的token' }
	const code = typeof rawCode === 'string' && rawCode.length <= 64 ? rawCode.replace(/\s+/g, '') : ''
	if (!/^[A-Za-z0-9]{6}$/.test(code)) return { errCode: 'PARAM_ERROR', errMsg: '请输入6位邀请码' }
	const inviteCode = code.toUpperCase()

	try {
		// 预览和加入共用尝试额度，先扣减再查询项目。
		if (!await consumeInviteAttempt(uid)) {
			return { errCode: 'INVITE_RATE_LIMITED', errMsg: '邀请码尝试次数过多，请稍后再试' }
		}
		const project = await findInviteProject(inviteCode)
		if (!project) return invalidInvite()
		const role = getProjectRole(project, uid)
		// 只有加入请求且调用者尚无项目角色时才写入名册。
		return join && !role ? await joinInviteProject(project, inviteCode, uid) : inviteResult(project, role)
	} catch (e) {
		return { errCode: 'INVITE_UNAVAILABLE', errMsg: '邀请码服务暂不可用，请稍后再试' }
	}
}

/**
 * 检查用户是否是项目成员（成员或管理员）
 * @param {string} projectId 项目ID
 * @param {string} uid 用户ID
 */
async function checkIsMember(projectId, uid) {
	const project = await db.collection('opendb-projects').doc(projectId).get()
	if (!project.data || project.data.length === 0) {
		return { success: false, error: '项目不存在' }
	}
	const projectData = project.data[0]
	const isMember = isProjectMember(projectData, uid)
	return { success: isMember, project: projectData, error: isMember ? null : '您不是该项目成员' }
}

/**
 * 检查用户是否是项目管理员
 * @param {string} projectId 项目ID
 * @param {string} uid 用户ID
 */
async function checkIsManager(projectId, uid) {
	const project = await db.collection('opendb-projects').doc(projectId).get()
	if (!project.data || project.data.length === 0) {
		return { success: false, error: '项目不存在' }
	}
	const projectData = project.data[0]
	const isManager = isProjectManager(projectData, uid)
	return { success: isManager, project: projectData, error: isManager ? null : '仅项目管理员可执行此操作' }
}

module.exports = {
	/**
	 * 前置钩子 - 验证用户登录状态
	 *
	 * 功能说明：
	 * - 验证客户端传递的 token 是否有效
	 * - 解析 token 获取用户 ID 存储到 this.userInfo
	 * - token 无效时抛出异常阻止后续方法执行
	 *
	 * @throws {Object} TOKEN_INVALID - token 缺失或无效
	 */
	_before: async function() {
		const clientInfo = this.getClientInfo()
		this.uniIdCommon = uniIdCommon.createInstance({ clientInfo })

		const token = this.getUniIdToken()
		if (!token) {
			throw { errCode: 'TOKEN_INVALID', errMsg: '缺少token' }
		}

		const payload = await this.uniIdCommon.checkToken(token)
		if (payload.errCode) {
			throw { errCode: payload.errCode, errMsg: payload.errMsg || '无效的token' }
		}

		this.userInfo = { uid: payload.uid }
	},

	/** 用邀请码 code 预览项目和当前用户的角色。 */
	async getInviteProject(code) {
		return useInvite(this.userInfo?.uid, code, false)
	},

	/** 用邀请码 code 加入项目，已有角色时直接返回。 */
	async joinByInviteCode(code) {
		return useInvite(this.userInfo?.uid, code, true)
	},

	/** 创建项目并将当前账号设为首任管理员。data 提供项目名称。 */
	async createProject(data) {
		const name = typeof data?.name === 'string' ? data.name.trim() : ''
		if (name.length < 2 || name.length > 50) return { errCode: 'PARAM_ERROR', errMsg: '项目名称须为2至50个字符' }
		const uid = this.userInfo.uid
		// 在 transaction 中确认创建者有效，再写入带首任管理员的项目。
		return withRosterTransaction(async transaction => {
			if (!await lockActiveUser(transaction, uid)) return { errCode: 'USER_UNAVAILABLE', errMsg: '该账号不可用' }
			const { id } = await transaction.collection(PROJECTS).add({ name, managers: [uid], members: [], archived: false })
			if (typeof id !== 'string' || !id) throw new Error('未确认项目创建')
			return { errCode: 0, id }
		}, 'CREATE_FAILED', '新建项目失败，请稍后重试')
	},

	/**
	 * 供项目管理员查询活跃账号（`status` 为 0 或未设置），并标记各账号在指定项目中的成员身份。
	 *
	 * @param {string} pid - 要查询成员身份的项目 ID，必填。
	 * @returns {Promise<Object>} 成功时返回 `members` 和 `userList`。
	 * `members` 是项目普通成员名单中的活跃账号 ID 数组。
	 * `userList` 包含活跃账号的 `_id`、`nickname`、`join_project`（是否已加入）和
	 * `role_in_project`（`管理员`、`成员` 或未加入时的 `null`）。无活跃账号时两个数组均为空。
	 * `pid` 为空时返回 `{ errCode: 'PARAM_IS_NULL', errMsg }`。
	 * 项目不存在或调用者不是项目管理员时返回 `{ errCode: 'PERMISSION_DENIED', errMsg }`。
	 */
	async getAllUsersWithMemberStatus(pid) {
		if (!pid) {
			return { errCode: 'PARAM_IS_NULL', errMsg: '参数不能为空' }
		}

		// 检查管理员权限（只有管理员才能管理成员）
		const check = await checkIsManager(pid, this.userInfo.uid)
		if (!check.success) {
			return { errCode: 'PERMISSION_DENIED', errMsg: check.error }
		}

		const projectData = check.project
		const members = Array.isArray(projectData.members) ? projectData.members : []

		// 获取可加入项目的活跃用户，排除已注销等不可用账号。
		const users = await db.collection(USERS).where(activeStatus).field({
			_id: true,
			nickname: true
		}).get()

		if (!users.data || users.data.length === 0) {
			return { members: [], userList: [] }
		}

		// 将每条候选账号 user 转成成员管理页所需的入项状态和角色。
		const userList = users.data.map(user => {
			const role = getProjectRole(projectData, user._id)
			return {
				...user,
				join_project: role !== '',
				role_in_project: role === 'manager' ? '管理员' : (role === 'member' ? '成员' : null)
			}
		})

		return {
			members: userList.filter(user => members.includes(user._id)).map(user => user._id),
			userList
		}
	},

	/**
	 * 获取项目成员列表
	 *
	 * 功能说明：
	 * - 获取项目所有成员（包括普通成员和管理员）
	 * - 返回成员的基本信息（ID、昵称）
	 * - 按昵称排序
	 *
	 * @param {string} pid - 项目ID
	 * @returns {Array} 成员列表，包含 _id, nickname
	 * @throws {Object} PERMISSION_DENIED - 非项目成员无权访问
	 */
	async getMembersList(pid) {
		if (!pid) {
			return { errCode: 'PARAM_IS_NULL', errMsg: '参数不能为空' }
		}

		// 检查权限
		const check = await checkIsMember(pid, this.userInfo.uid)
		if (!check.success) {
			return { errCode: 'PERMISSION_DENIED', errMsg: check.error }
		}

		const projectData = check.project
		const members = Array.isArray(projectData.members) ? projectData.members : []
		const managers = Array.isArray(projectData.managers) ? projectData.managers : []

		// 名册为空时直接返回，跳过用户查询。
		if (members.length === 0 && managers.length === 0) {
			return []
		}

		const users = await db.collection(USERS).where(dbCmd.and([{
			_id: dbCmd.in([...new Set([...members, ...managers])])
		}, activeStatus])).field({
			_id: true,
			nickname: true
		}).orderBy('nickname', 'asc').get()

		return users.data
	},

	/**
	 * 更新项目信息
	 *
	 * 功能说明：
	 * - 更新项目的基本信息
	 * - 仅允许更新指定字段：name, description, cover, archived, archived_date
	 *
	 * @param {string} projectId - 项目ID
	 * @param {Object} data - 更新数据
	 * @param {string} [data.name] - 项目名称
	 * @param {string} [data.description] - 项目描述
	 * @param {Object} [data.cover] - 项目封面
	 * @param {boolean} [data.archived] - 是否归档
	 * @param {number} [data.archived_date] - 归档时间戳
	 * @returns {Object} { errCode: 0, errMsg: '更新成功' }
	 * @throws {Object} PERMISSION_DENIED - 非项目管理员无权操作
	 */
	async updateProject(projectId, data) {
		if (!projectId) {
			return { errCode: 'PARAM_ERROR', errMsg: '项目ID不能为空' }
		}

		// 检查管理员权限
		const check = await checkIsManager(projectId, this.userInfo.uid)
		if (!check.success) {
			return { errCode: 'PERMISSION_DENIED', errMsg: check.error }
		}

		// 逐项提取已提交的白名单字段，防止此接口覆盖名册或邀请码。
		const allowedFields = ['name', 'description', 'cover', 'archived', 'archived_date']
		const updateData = {}
		for (const key of allowedFields) {
			if (key in data) {
				updateData[key] = data[key]
			}
		}

		if (Object.keys(updateData).length === 0) {
			return { errCode: 'PARAM_ERROR', errMsg: '没有可更新的字段' }
		}

		try {
			await db.collection('opendb-projects').doc(projectId).update(updateData)
			return { errCode: 0, errMsg: '更新成功' }
		} catch (e) {
			return { errCode: 'UPDATE_FAILED', errMsg: e.message }
		}
	},

	/**
	 * 删除项目
	 *
	 * 功能说明：
	 * - 删除项目及其所有关联数据
	 * - 关联数据包括：任务(opendb-task)、分组(task-group)、日志(opendb-task-logs)
	 * - 此操作不可恢复
	 *
	 * @param {string} projectId - 项目ID
	 * @returns {Object} { errCode: 0, errMsg: '项目已删除' }
	 * @throws {Object} PERMISSION_DENIED - 非项目管理员无权操作
	 */
	async deleteProject(projectId) {
		if (!projectId) {
			return { errCode: 'PARAM_ERROR', errMsg: '项目ID不能为空' }
		}

		// 检查管理员权限
		const check = await checkIsManager(projectId, this.userInfo.uid)
		if (!check.success) {
			return { errCode: 'PERMISSION_DENIED', errMsg: check.error }
		}

		try {
			// 删除项目下的所有任务
			await db.collection('opendb-task').where({
				project_id: projectId
			}).remove()

			// 删除项目下的所有分组
			await db.collection('task-group').where({
				project_id: projectId
			}).remove()

			// 删除项目下的所有日志
			await db.collection('opendb-task-logs').where({
				project_id: projectId
			}).remove()

			// 删除项目本身
			await db.collection('opendb-projects').doc(projectId).remove()

			return { errCode: 0, errMsg: '项目已删除' }
		} catch (e) {
			return { errCode: 'DELETE_FAILED', errMsg: e.message }
		}
	},

	/**
	 * 归档/取消归档项目
	 *
	 * 功能说明：
	 * - 切换项目的归档状态
	 * - 归档后项目从活跃列表中隐藏，但数据保留
	 * - 可随时取消归档恢复到活跃状态
	 *
	 * @param {string} projectId - 项目ID
	 * @returns {Object} { errCode: 0, errMsg: '...', data: { archived: boolean } }
	 * @throws {Object} PERMISSION_DENIED - 非项目管理员无权操作
	 */
	async toggleArchive(projectId) {
		if (!projectId) {
			return { errCode: 'PARAM_ERROR', errMsg: '项目ID不能为空' }
		}

		// 检查管理员权限
		const check = await checkIsManager(projectId, this.userInfo.uid)
		if (!check.success) {
			return { errCode: 'PERMISSION_DENIED', errMsg: check.error }
		}

		const isCurrentlyArchived = check.project.archived || false
		const newArchivedState = !isCurrentlyArchived

		try {
			await db.collection('opendb-projects').doc(projectId).update({
				archived: newArchivedState,
				archived_date: newArchivedState ? Date.now() : null
			})
			return {
				errCode: 0,
				errMsg: newArchivedState ? '项目已归档' : '已取消归档',
				data: { archived: newArchivedState }
			}
		} catch (e) {
			return { errCode: 'UPDATE_FAILED', errMsg: e.message }
		}
	},

	/**
	 * 添加项目成员
	 *
	 * 功能说明：
	 * - 将用户添加为项目的普通成员
	 * - 已是成员或管理员的用户不能重复添加
	 *
	 * @param {string} projectId - 项目ID
	 * @param {string} userId - 要添加的用户ID
	 * @returns {Object} { errCode: 0, errMsg: '成员添加成功' }
	 * @throws {Object} PERMISSION_DENIED - 非项目管理员无权操作
	 * @throws {Object} ALREADY_MEMBER - 用户已是项目成员
	 */
	async addMember(projectId, userId) {
		if (typeof projectId !== 'string' || !projectId || typeof userId !== 'string' || !userId) {
			return { errCode: 'PARAM_ERROR', errMsg: '参数不完整' }
		}

		// 检查管理员权限
		const check = await checkIsManager(projectId, this.userInfo.uid)
		if (!check.success) {
			return { errCode: 'PERMISSION_DENIED', errMsg: check.error }
		}

		// 检查用户是否已经是成员
		if (isProjectMember(check.project, userId)) {
			return { errCode: 'ALREADY_MEMBER', errMsg: '该用户已经是项目成员' }
		}

		return withRosterTransaction(transaction => writeRoster(transaction, projectId, this.userInfo.uid, userId, 'add'),
			'ADD_FAILED', '添加成员失败，请稍后重试')
	},

	/**
	 * 移除项目成员
	 *
	 * 功能说明：
	 * - 从项目中移除普通成员
	 * - 管理员不能被移除（需先取消管理员权限）
	 *
	 * @param {string} projectId - 项目ID
	 * @param {string} userId - 要移除的用户ID
	 * @returns {Object} { errCode: 0, errMsg: '成员已移除' }
	 * @throws {Object} PERMISSION_DENIED - 非项目管理员无权操作
	 * @throws {Object} CANNOT_REMOVE_MANAGER - 不能移除管理员
	 */
	async removeMember(projectId, userId) {
		if (!projectId || !userId) {
			return { errCode: 'PARAM_ERROR', errMsg: '参数不完整' }
		}

		// 检查管理员权限
		const check = await checkIsManager(projectId, this.userInfo.uid)
		if (!check.success) {
			return { errCode: 'PERMISSION_DENIED', errMsg: check.error }
		}

		// 不能移除管理员
		if (isProjectManager(check.project, userId)) {
			return { errCode: 'CANNOT_REMOVE_MANAGER', errMsg: '不能移除项目管理员' }
		}

		try {
			await db.collection('opendb-projects').doc(projectId).update({
				members: dbCmd.pull(userId)
			})
			return { errCode: 0, errMsg: '成员已移除' }
		} catch (e) {
			return { errCode: 'REMOVE_FAILED', errMsg: e.message }
		}
	},

	/**
	 * 设置/取消管理员权限
	 *
	 * 功能说明：
	 * - 将普通成员提升为管理员，或将管理员降级为普通成员
	 * - 不能更改自己的管理员权限
	 * - 设为管理员时自动从普通成员列表移除
	 * - 取消管理员时自动添加到普通成员列表
	 *
	 * @param {string} projectId - 项目ID
	 * @param {string} userId - 目标用户ID
	 * @param {boolean} isManager - true: 设为管理员, false: 取消管理员
	 * @returns {Object} { errCode: 0, errMsg: '已设为管理员' | '已取消管理员' }
	 * @throws {Object} PERMISSION_DENIED - 非项目管理员无权操作
	 * @throws {Object} CANNOT_CHANGE_SELF - 不能更改自己的权限
	 */
	async toggleManager(projectId, userId, isManager) {
		if (typeof projectId !== 'string' || !projectId || typeof userId !== 'string' || !userId || typeof isManager !== 'boolean') {
			return { errCode: 'PARAM_ERROR', errMsg: '参数不完整' }
		}

		// 检查管理员权限
		const check = await checkIsManager(projectId, this.userInfo.uid)
		if (!check.success) {
			return { errCode: 'PERMISSION_DENIED', errMsg: check.error }
		}

		// 不能操作自己
		if (userId === this.userInfo.uid) {
			return { errCode: 'CANNOT_CHANGE_SELF', errMsg: '不能更改自己的管理员权限' }
		}

		return withRosterTransaction(transaction => writeRoster(transaction, projectId, this.userInfo.uid, userId, isManager ? 'promote' : 'demote'),
			'UPDATE_FAILED', '更新项目角色失败，请稍后重试')
	}
}
