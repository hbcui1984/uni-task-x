const UID = 'project-co-invite-test-user'
const PROJECT_ID = 'project-co-invite-test-project'
const CODE = 'AB12CD'
/** 获取项目集合的测试替身，用于设置项目及名册读写结果。 */
const projects = () => uniCloudTest.db.collection('opendb-projects')
/** 获取邀请码额度集合的测试替身，用于模拟计数窗口和扣减。 */
const limits = () => uniCloudTest.db.collection('project-invite-rate-limits')
const clientInfo = { appId: '__UNI__7E10DA8', uniPlatform: 'web', platform: 'web', locale: 'zh-Hans' }

/** 在测试运行时调用认证方法 method，params 是业务入参，token 是可选的测试令牌。 */
function authMethod(method, params, token) {
	return uniCloudTest.triggerHttp('uni-id-co', {
		path: `/${method}`, method: 'POST', headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ clientInfo, params, uniIdToken: token })
	})
}

/** 通过离线注册流程签发测试令牌，并模拟账号持有该令牌。 */
async function issueToken() {
	const users = uniCloudTest.db.collection('uni-id-users')
	users.get.mockImplementation(query => ({ data: query.doc === UID ? [{ _id: UID, role: ['admin'] }] : [] }))
	users.add.mockResolvedValue({ id: UID })
	users.update.mockResolvedValue({ updated: 1 })
	uniCloudTest.db.collection('uni-id-log').add.mockResolvedValue({ id: 'invite-test-auth-log' })
	const auth = await authMethod('registerAdmin', {
		username: 'project_co_fixture', password: 'ProjectCoFixture123!'
	})
	expect(auth).toMatchObject({ errCode: 0, newToken: { token: expect.any(String) } })
	const token = auth.newToken.token
	users.get.mockImplementation(({ doc }) => ({ data: doc === UID ? [{ _id: UID, role: ['admin'], token: [token] }] : [] }))
	return token
}

/** 创建持有新签发测试令牌的项目云对象客户端。 */
async function authenticatedClient() {
	return uniCloudTest.importObject('project-co', { token: await issueToken() })
}

/** 构造默认可用的受邀项目，fields 可覆盖角色名册、有效期等字段。 */
function project(fields = {}) {
	return {
		_id: PROJECT_ID, name: '测试项目', description: '测试描述',
		managers: ['another-manager'], members: ['another-member'],
		invite_code: CODE, invite_code_expires: Date.now() + 60000, ...fields
	}
}

test('缺少 token 时拒绝预览和加入', async () => {
	const client = uniCloudTest.importObject('project-co')
	// 两个入口都必须在查项目或扣减额度前拒绝匿名请求。
	for (const method of ['getInviteProject', 'joinByInviteCode']) {
		const result = await client[method](CODE).catch(error => error)
		expect(result).toMatchObject({ errCode: 'TOKEN_INVALID' })
	}
	expect(limits().update).not.toHaveBeenCalled()
	expect(projects().get).not.toHaveBeenCalled()
})

test('历史项目的非数组名单不授予成员或管理员权限', async () => {
	const client = await authenticatedClient()
	projects().get.mockResolvedValue({ data: [project({ managers: UID, members: UID })] })
	const users = uniCloudTest.db.collection('uni-id-users').get
	const userReads = users.mock.calls.length

	expect(await client.getMembersList(PROJECT_ID)).toMatchObject({ errCode: 'PERMISSION_DENIED' })
	expect(await client.updateProject(PROJECT_ID, { name: '更新项目' })).toMatchObject({ errCode: 'PERMISSION_DENIED' })
	expect(users).toHaveBeenCalledTimes(userReads + 2)
	expect(projects().update).not.toHaveBeenCalled()
})

test('新建项目先校验名称，事务不可用时不得单独写入项目', async () => {
	const client = await authenticatedClient()
	expect(await client.createProject({ name: ' ' })).toMatchObject({ errCode: 'PARAM_ERROR' })
	expect(await client.createProject({ name: '新建项目' })).toMatchObject({ errCode: 'CREATE_FAILED' })
	expect(projects().add).not.toHaveBeenCalled()
})

// 注册注销和会话撤销用例，复用每个用例中新签发的凭据。
describe('账号注销', () => {
	let token
	let users
	// 签发合法令牌后清空签发引起的写入记录，以便断言注销副作用。
	beforeEach(async () => {
		token = await issueToken()
		users = uniCloudTest.db.collection('uni-id-users')
		users.update.mockClear()
	})

	test('归档项目的重复管理员 UID 与普通成员都不能代替另一位管理员', async () => {
		projects().get.mockResolvedValue({ data: [project({ managers: [UID, UID], archived: true })] })
		expect(await authMethod('closeAccount', undefined, token)).toMatchObject({ errCode: 'ACCOUNT_CLOSE_SOLE_MANAGER' })
		const { where } = projects().get.mock.calls[0][0]
		expect(where.$or.flat()).toEqual([{ managers: { $in: [[UID]] } }, { members: { $in: [[UID]] } }])
		expect(users.set).not.toHaveBeenCalled()
		expect(users.update).not.toHaveBeenCalled()
		expect(projects().update).not.toHaveBeenCalled()
	})

	test('无法找到另外一位有效管理员时拒绝注销', async () => {
		projects().get.mockResolvedValue({ data: [project({ managers: [UID, 'closed-manager'] })] })
		expect(await authMethod('closeAccount', undefined, token)).toMatchObject({ errCode: 'ACCOUNT_CLOSE_SOLE_MANAGER' })
		expect(users.set).not.toHaveBeenCalled()
	})

	test('超出事务项目上限时返回可处理的错误，不清除资料', async () => {
		users.get.mockClear()
		projects().get.mockResolvedValue({ data: Array.from({ length: 21 }, (_, i) => project({ _id: `project-${i}`, managers: [UID, 'another-manager'] })) })
		expect(await authMethod('closeAccount', undefined, token)).toMatchObject({ errCode: 'ACCOUNT_CLOSE_TOO_MANY_PROJECTS' })
		expect(users.get.mock.calls.every(([query]) => query.doc === UID)).toBe(true)
		expect(users.set).not.toHaveBeenCalled()
	})

	test('事务不可用时注销失败且不进行非事务写入', async () => {
		projects().get.mockResolvedValue({ data: [] })
		expect(await authMethod('closeAccount', undefined, token)).toMatchObject({ errCode: 'ACCOUNT_CLOSE_RETRY' })
		expect(users.set).not.toHaveBeenCalled()
		expect(projects().update).not.toHaveBeenCalled()
		expect(uniCloudTest.db.collection('task-comments').remove).not.toHaveBeenCalled()
	})

	test('uni-id-co 拒绝缺失令牌的注销请求，且不读取名册或写入账号', async () => {
		const result = await authMethod('closeAccount')
		expect(result.errCode).toBe('uni-id-check-token-failed')
		expect(projects().get).not.toHaveBeenCalled()
		expect(users.update).not.toHaveBeenCalled()
		expect(users.set).not.toHaveBeenCalled()
	})

	test('签名仍有效的令牌因账号关闭、清空令牌或撤销时间而在云对象鉴权处失效', async () => {
		const projectApi = uniCloudTest.importObject('project-co', { token })
		// 保持同一枚签名有效的令牌，分别模拟三种服务端撤销状态。
		for (const user of [
			{ status: 4, token: [token] },
			{ status: 0, token: [] },
			{ status: 0, token: [token], valid_token_date: Date.now() + 1000 }
		]) {
			users.get.mockResolvedValue({ data: [{ _id: UID, ...user }] })
			expect(await projectApi.getInviteProject(CODE).catch(error => error)).toMatchObject({ errCode: 'uni-id-check-token-failed' })
			expect(await authMethod('closeAccount', undefined, token)).toMatchObject({ errCode: 'uni-id-check-token-failed' })
		}
		expect(projects().get).not.toHaveBeenCalled()
	})
})

// 注册邀请码格式、查找、幂等与共享额度的用例。
describe('project-co 邀请码', () => {
	let client

	// 默认令牌有效且额度可扣减，涉及限流的用例再覆盖替身。
	beforeEach(async () => {
		client = await authenticatedClient()
		limits().update.mockResolvedValue({ updated: 1 })
	})

	test('预览只返回公开字段，按当前账号计算角色且管理员优先', async () => {
		projects().get.mockResolvedValueOnce({ data: [project()] })
			.mockResolvedValueOnce({ data: [project({ members: [UID], description: undefined })] })
			.mockResolvedValueOnce({ data: [project({ managers: [UID], members: [UID] })] })
		expect(await client.getInviteProject(' aB 12cd ')).toEqual({
			errCode: 0, data: { _id: PROJECT_ID, name: '测试项目', description: '测试描述', role: '' }
		})
		expect(await client.getInviteProject(CODE)).toEqual({
			errCode: 0, data: { _id: PROJECT_ID, name: '测试项目', role: 'member' }
		})
		expect(await client.getInviteProject(CODE)).toMatchObject({ errCode: 0, data: { role: 'manager' } })
		expect(projects().get).toHaveBeenCalledWith(expect.objectContaining({
			where: expect.objectContaining({ invite_code: CODE, archived: expect.any(Object), invite_code_expires: expect.any(Object) }),
			limit: 2
		}))
		expect(projects().update).not.toHaveBeenCalled()
	})

	test('拒绝非字符串、非法字符和超长邀请码，不扣额度', async () => {
		// 分别覆盖类型、字符集和长度错误，确认这些输入不会消耗额度。
		for (const code of [{ $ne: null }, ['AB12CD'], 123456, 'AB-2CD', 'ＡB12CD', 'A'.repeat(65)]) {
			expect(await client.joinByInviteCode(code)).toMatchObject({ errCode: 'PARAM_ERROR' })
		}
		expect(limits().update).not.toHaveBeenCalled()
		expect(projects().get).not.toHaveBeenCalled()
	})

	test('对未命中、已归档、已过期和多个有效项目使用同一个错误', async () => {
		projects().get.mockResolvedValueOnce({ data: [] })
			.mockResolvedValueOnce({ data: [project({ archived: true })] })
			.mockResolvedValueOnce({ data: [project({ invite_code_expires: Date.now() - 1 })] })
			.mockResolvedValueOnce({ data: [project(), project({ _id: 'other-project' })] })
		// 依次消耗上面四个查询结果，断言对外错误完全一致。
		for (let i = 0; i < 4; i++) {
			expect(await client.getInviteProject(CODE)).toEqual({ errCode: 'INVITE_INVALID', errMsg: '邀请码无效或已过期' })
		}
		expect(projects().update).not.toHaveBeenCalled()
	})

	test('对已加入的账号保持幂等', async () => {
		projects().get.mockResolvedValue({ data: [project({ managers: [UID] })] })
		expect(await client.joinByInviteCode(CODE)).toMatchObject({ errCode: 0, data: { role: 'manager' } })
		expect(projects().update).not.toHaveBeenCalled()
	})

	test('邀请码命中后，事务不可用时普通或旧空名单均不得单独写入', async () => {
		// 现有数组和历史空名册都必须走事务，覆盖这两条写入路径。
		for (const members of [['another-member'], null]) {
			projects().get.mockResolvedValueOnce({ data: [project({ members })] })
			expect(await client.joinByInviteCode(CODE)).toMatchObject({ errCode: 'INVITE_UNAVAILABLE' })
		}
		expect(projects().update).not.toHaveBeenCalled()
	})

	test('首次写入与后续扣减在两个接口之间共享 8 次额度', async () => {
		let bucket
		limits().get.mockImplementation(() => ({ data: bucket ? [bucket] : [] }))
		// data 是首次写入的额度窗口，复制到内存供后续请求读取。
		limits().add.mockImplementation(({ data }) => {
			bucket = { ...data }
			return { id: data._id }
		})
		// where 是条件更新的过滤器，模拟每次只给正确的账号原子扣减一次。
		limits().update.mockImplementation(({ where }) => {
			expect(where._id).toBe(UID)
			// 窗口缺失或已用尽时保持计数不变，模拟条件未命中。
			if (!bucket || bucket.attempts >= 8) return { updated: 0 }
			bucket.attempts++
			return { updated: 1 }
		})
		projects().get.mockResolvedValue({ data: [] })
		// 交替调用四轮，两个入口合计消耗同一窗口的八次额度。
		for (let i = 0; i < 4; i++) {
			expect(await client.getInviteProject(CODE)).toMatchObject({ errCode: 'INVITE_INVALID' })
			expect(await client.joinByInviteCode(CODE)).toMatchObject({ errCode: 'INVITE_INVALID' })
		}
		expect(await client.joinByInviteCode(CODE)).toMatchObject({ errCode: 'INVITE_RATE_LIMITED' })
		expect(bucket).toMatchObject({ _id: UID, attempts: 8, window_end: expect.any(Number) })
		expect(projects().get).toHaveBeenCalledTimes(8)
	})

	test('处理过期计数及首次写入的并发冲突', async () => {
		projects().get.mockResolvedValue({ data: [] })
		limits().update.mockResolvedValueOnce({ updated: 0 }).mockResolvedValueOnce({ updated: 1 })
		limits().get.mockResolvedValueOnce({ data: [{ window_end: Date.now() - 1, attempts: 8 }] })
		expect(await client.getInviteProject(CODE)).toMatchObject({ errCode: 'INVITE_INVALID' })
		expect(limits().update).toHaveBeenLastCalledWith(expect.objectContaining({
			data: { window_end: expect.any(Number), attempts: 1 }
		}))
		limits().update.mockResolvedValueOnce({ updated: 0 }).mockResolvedValueOnce({ updated: 1 })
		limits().get.mockResolvedValueOnce({ data: [] })
			.mockResolvedValueOnce({ data: [{ window_end: Date.now() + 60000, attempts: 1 }] })
		limits().add.mockRejectedValueOnce(new Error('mock duplicate id'))
		expect(await client.joinByInviteCode(CODE)).toMatchObject({ errCode: 'INVITE_INVALID' })
		expect(limits().update).toHaveBeenCalledTimes(4)
	})

	test('限流存储出错时停止查码且隐藏后端异常', async () => {
		limits().update.mockRejectedValue(new Error('internal database error'))
		expect(await client.getInviteProject(CODE)).toEqual({ errCode: 'INVITE_UNAVAILABLE', errMsg: '邀请码服务暂不可用，请稍后再试' })
		expect(projects().get).not.toHaveBeenCalled()
	})
})
