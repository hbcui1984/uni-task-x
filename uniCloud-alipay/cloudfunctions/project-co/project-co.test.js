const UID = 'project-co-invite-test-user'
const PROJECT_ID = 'project-co-invite-test-project'
const CODE = 'AB12CD'
const projects = () => uniCloudTest.db.collection('opendb-projects')
const limits = () => uniCloudTest.db.collection('project-invite-rate-limits')

async function authenticatedClient() {
	const users = uniCloudTest.db.collection('uni-id-users')
	users.get.mockImplementation(query => ({ data: query.doc === UID ? [{ _id: UID, role: ['admin'] }] : [] }))
	users.add.mockResolvedValue({ id: UID })
	users.update.mockResolvedValue({ updated: 1 })
	uniCloudTest.db.collection('uni-id-log').add.mockResolvedValue({ id: 'invite-test-auth-log' })
	const auth = await uniCloudTest.triggerHttp('uni-id-co', {
		path: '/registerAdmin', method: 'POST', headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			clientInfo: { appId: '__UNI__7E10DA8', uniPlatform: 'web', platform: 'web', locale: 'zh-Hans' },
			params: { username: 'project_co_fixture', password: 'ProjectCoFixture123!' }
		})
	})
	expect(auth).toMatchObject({ errCode: 0, newToken: { token: expect.any(String) } })
	return uniCloudTest.importObject('project-co', { token: auth.newToken.token })
}

function project(fields = {}) {
	return {
		_id: PROJECT_ID, name: '测试项目', description: '测试描述',
		managers: ['another-manager'], members: ['another-member'],
		invite_code: CODE, invite_code_expires: Date.now() + 60000, ...fields
	}
}

test('缺少 token 时拒绝预览和加入', async () => {
	const client = uniCloudTest.importObject('project-co')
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
	expect(users).toHaveBeenCalledTimes(userReads)
	expect(projects().update).not.toHaveBeenCalled()
})

describe('project-co 邀请码', () => {
	let client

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

	test('单条更新绑定 token uid、项目、邀请码版本与数据库时间', async () => {
		const snapshot = project()
		projects().get.mockResolvedValue({ data: [snapshot] })
		projects().update.mockResolvedValue({ updated: 1 })
		expect(await client.joinByInviteCode(CODE, 'other-uid', 'other-project')).toEqual({
			errCode: 0, data: { _id: PROJECT_ID, name: '测试项目', description: '测试描述', role: 'member' }
		})
		expect(projects().update).toHaveBeenCalledTimes(1)
		const [query] = projects().update.mock.calls[0]
		const where = JSON.stringify(query.where)
		for (const part of [PROJECT_ID, CODE, String(snapshot.invite_code_expires), 'archived', 'managers', 'members', UID, '$$NOW', 'dateFromString']) {
			expect(where).toContain(part)
		}
		expect(Object.keys(query.data)).toEqual(['members'])
		const data = JSON.stringify(query.data)
		expect(data).toContain('addToSet')
		expect(data).toContain(UID)
		expect(data).not.toContain('other-uid')
		expect(data).not.toContain('another-member')
	})

	test('竞争写入未命中时只接受原项目、原有效期下已存在的角色', async () => {
		const snapshot = project()
		projects().update.mockResolvedValue({ updated: 0 })
		projects().get.mockResolvedValueOnce({ data: [snapshot] })
			.mockResolvedValueOnce({ data: [project({ ...snapshot, members: [UID] })] })
			.mockResolvedValueOnce({ data: [snapshot] })
			.mockResolvedValueOnce({ data: [project({ ...snapshot, members: [UID], invite_code_expires: snapshot.invite_code_expires + 1 })] })
			.mockResolvedValueOnce({ data: [snapshot] })
			.mockResolvedValueOnce({ data: [] })
		expect(await client.joinByInviteCode(CODE)).toMatchObject({ errCode: 0, data: { role: 'member' } })
		expect(await client.joinByInviteCode(CODE)).toMatchObject({ errCode: 'INVITE_INVALID' })
		expect(await client.joinByInviteCode(CODE)).toMatchObject({ errCode: 'INVITE_INVALID' })
		expect(projects().update).toHaveBeenCalledTimes(3)
	})

	test('旧名单为 null 时仅初始化空名单，竞争失败后追加到新名单', async () => {
		const snapshot = project({ members: null })
		projects().get.mockResolvedValueOnce({ data: [snapshot] })
			.mockResolvedValueOnce({ data: [{ ...snapshot, members: ['other-uid'] }] })
		projects().update.mockResolvedValueOnce({ updated: 0 }).mockResolvedValueOnce({ updated: 1 })
		expect(await client.joinByInviteCode(CODE)).toMatchObject({ errCode: 0, data: { role: 'member' } })
		const [[initial], [retry]] = projects().update.mock.calls
		expect(JSON.stringify(initial.data)).toContain('set')
		expect(JSON.stringify(retry.data)).toContain('addToSet')
		expect(JSON.stringify(retry.data)).not.toContain('other-uid')
	})

	test('首次写入与后续扣减在两个接口之间共享 8 次额度', async () => {
		let bucket
		limits().get.mockImplementation(() => ({ data: bucket ? [bucket] : [] }))
		limits().add.mockImplementation(({ data }) => {
			bucket = { ...data }
			return { id: data._id }
		})
		limits().update.mockImplementation(({ where }) => {
			expect(where._id).toBe(UID)
			if (!bucket || bucket.attempts >= 8) return { updated: 0 }
			bucket.attempts++
			return { updated: 1 }
		})
		projects().get.mockResolvedValue({ data: [] })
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
