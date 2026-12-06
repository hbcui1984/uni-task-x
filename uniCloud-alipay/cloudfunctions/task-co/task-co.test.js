const UID = 'task-co-test-member'
const PROJECT = 'task-co-test-project'
const TASK = 'task-co-test-task'
const COMMENT = 'task-co-test-comment'
const ATTACHMENT = { fileID: 'cloud://fixture-space/notes.txt', url: 'cloud://fixture-space/notes.txt',
  name: 'notes.txt', path: '/tmp/notes.txt', extname: 'txt', size: 0 }

/** 获取名为 name 的集合测试替身。 */
const collection = name => uniCloudTest.db.collection(name)

/** 构造测试用的 JSON POST 请求，path 是方法路径，body 是字符串或字节缓冲请求体。 */
function http(path, body) {
  return { path, method: 'POST', headers: { 'content-type': 'application/json' }, body }
}

/** 为模拟用户签发离线测试令牌，并让账号查询返回持有令牌的记录。 */
async function mockLogin() {
  const users = collection('uni-id-users')
  users.get.mockImplementation(query => ({ data: query.doc === UID ? [{ _id: UID, role: ['admin'] }] : [] }))
  users.add.mockResolvedValue({ id: UID })
  users.update.mockResolvedValue({ updated: 1 })
  collection('uni-id-log').add.mockResolvedValue({ id: 'test-auth-log' })
  // 用本地认证对象给 mock 账号签发测试凭据，数据库操作由测试框架接管。
  const result = await uniCloudTest.triggerHttp('uni-id-co', http('/registerAdmin', JSON.stringify({
    clientInfo: { appId: '__UNI__7E10DA8', uniPlatform: 'web', platform: 'web', locale: 'zh-Hans' },
    params: { username: 'task_co_fixture', password: 'TaskCoFixture123!' }
  })))
  expect(result).toMatchObject({ errCode: 0, newToken: { token: expect.any(String) } })
  users.get.mockImplementation(({ doc }) => ({ data: doc === UID ? [{ _id: UID, role: ['admin'], token: [result.newToken.token] }] : [] }))
  return { token: result.newToken.token }
}

/** 配置项目查询的模拟结果，fields 指定名册等项目字段。 */
function mockProject(fields = { managers: [], members: [UID] }) {
  collection('opendb-projects').get.mockResolvedValue({ data: [{ _id: PROJECT, ...fields }] })
}

/** 配置任务查询的模拟结果，fields 覆盖任务快照中的默认字段。 */
function mockTask(fields = {}) {
  collection('opendb-task').get.mockResolvedValue({ data: [{
    _id: TASK, project_id: PROJECT, title: '测试任务', status: 2, ...fields
  }] })
}

test('缺少登录凭据时在数据库查询之前拒绝调用', async () => {
  const client = uniCloudTest.importObject('task-co')
  const result = await client.getTaskList({ project_id: PROJECT }).catch(error => error)
  expect(result).toMatchObject({ errCode: 'TOKEN_INVALID' })
  const append = await client.appendAttachments(TASK, [ATTACHMENT]).catch(error => error)
  expect(append).toMatchObject({ errCode: 'TOKEN_INVALID' })
  expect(collection('opendb-task').get).not.toHaveBeenCalled()
  expect(collection('opendb-projects').get).not.toHaveBeenCalled()
})

// 注册已登录用户的任务写入、动态查询和业务校验用例。
describe('task-co 本地权限和参数校验', () => {
  let auth
  let client

  // 用独立令牌和默认项目、任务快照初始化每个用例。
  beforeEach(async () => {
    auth = await mockLogin()
    client = uniCloudTest.importObject('task-co', auth)
    mockProject()
    mockTask()
  })

  test('普通调用与 URL 化 JSON 均可创建任务并保留优先级 0', async () => {
    const tasks = collection('opendb-task')
    tasks.add.mockResolvedValue({ id: TASK })
    const input = { project_id: PROJECT, title: '测试任务', priority: 0 }
    const result = { errCode: 0, data: { task_id: TASK } }
    expect(await client.addTask(input)).toMatchObject(result)
    expect(await uniCloudTest.triggerHttp('task-co', http('/addTask', JSON.stringify(input)), auth)).toMatchObject(result)
    expect(await uniCloudTest.triggerHttp('task-co', http('/addTask', Buffer.from(JSON.stringify(input))), auth)).toMatchObject(result)
    expect(tasks.add).toHaveBeenCalledTimes(3)
    expect(tasks.add).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      project_id: PROJECT, priority: 0, status: 0
    }) }))
  })

  test('拒绝格式错误、非对象及超长 URL 化请求体', async () => {
    // 遍历缺失、解析失败、类型错误和超过字节限制的请求体。
    for (const body of [null, '{', '[]', 'null', JSON.stringify({ content: '文'.repeat(25000) })]) {
      expect(await uniCloudTest.triggerHttp('task-co', http('/updateTask', body), auth)).toMatchObject({ errCode: 'PARAM_ERROR' })
    }
    expect(collection('opendb-task').update).not.toHaveBeenCalled()
  })

  test('创建任务在 Unicode 长度边界完整保存标题和正文，超长写入被拒绝', async () => {
    const tasks = collection('opendb-task')
    tasks.add.mockResolvedValue({ id: TASK })
    const title = '😀'.repeat(100)
    const content = '😀'.repeat(10000)
    expect(await client.addTask({ project_id: PROJECT, title, content, deadline: 0 })).toMatchObject({ errCode: 0 })
    expect(tasks.add).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ title, content, deadline: 0 }) }))
    // 标题和正文分别超出一个码元，三个入口都应在写入前拒绝。
    for (const fields of [{ title: `${title}字` }, { content: `${content}字` }]) {
      expect(await client.addTask({ project_id: PROJECT, title, ...fields })).toMatchObject({ errCode: 'PARAM_ERROR' })
      expect(await client.updateTask({ id: TASK, ...fields })).toMatchObject({ errCode: 'PARAM_ERROR' })
      expect(await uniCloudTest.triggerHttp('task-co', http('/updateTask', JSON.stringify({ id: TASK, ...fields })), auth))
        .toMatchObject({ errCode: 'PARAM_ERROR' })
    }
    expect(tasks.add).toHaveBeenCalledTimes(1)
    expect(tasks.update).not.toHaveBeenCalled()
  })

  test('URL 化更新只使用允许的业务字段', async () => {
    mockTask({ content: '' })
    const body = JSON.stringify({
      id: TASK, content: '', parent_id: 'another-task', attachments: [], completion_uid: 'another-user', update_uid: 'another-user'
    })
    expect(await uniCloudTest.triggerHttp('task-co', http('/updateTask', body), auth)).toMatchObject({ errCode: 0 })
    expect(collection('opendb-task').update).not.toHaveBeenCalled()
    expect(collection('opendb-task-logs').add).not.toHaveBeenCalled()
  })

  test('空更新和相同值不写任务或日志，也不重新校验存量关联', async () => {
    mockTask({ title: '旧'.repeat(210), content: '旧'.repeat(20100), priority: 0, order: 0,
      deadline: 0, group_id: 'former-group', assignee: 'former-user', completion_uid: UID })
    // 分别省略字段和重提交同值，两种情况都应跳过写入及旧引用校验。
    for (const fields of [{}, { status: 2, priority: 0, order: 0, deadline: 0, group_id: 'former-group', assignee: 'former-user' }]) {
      expect(await client.updateTask({ id: TASK, ...fields })).toMatchObject({ errCode: 0, data: { task_id: TASK } })
    }
    expect(collection('task-group').get).not.toHaveBeenCalled()
    expect(collection('opendb-task').update).not.toHaveBeenCalled()
    expect(collection('opendb-task-logs').add).not.toHaveBeenCalled()
  })

  test('拒绝项目转移、跨项目分组及外部负责人', async () => {
    collection('task-group').get.mockResolvedValue({ data: [{ project_id: 'another-project' }] })
    expect(await client.updateTask({ id: TASK, project_id: 'another-project' })).toMatchObject({ errCode: 'PROJECT_CHANGE_NOT_ALLOWED' })
    expect(await client.updateTask({ id: TASK, group_id: 'another-group' })).toMatchObject({ errCode: 'PARAM_ERROR' })
    expect(await client.updateTask({ id: TASK, assignee: 'another-user' })).toMatchObject({ errCode: 'PARAM_ERROR' })
    expect(collection('opendb-task').update).not.toHaveBeenCalled()
  })

  test('非成员无法操作项目或任务，原负责人和评论作者也须仍在项目中', async () => {
    mockProject({ managers: [], members: ['another-user'] })
    mockTask({ assignee: UID })
    collection('task-comments').get.mockResolvedValue({ data: [{ user_id: UID, task_id: TASK }] })
    const cases = [
      () => client.addTask({ project_id: PROJECT, title: '测试任务' }),
      () => client.getTaskList({ project_id: PROJECT }),
      () => client.getProjectLogs({ project_id: PROJECT }),
      () => client.updateTask({ id: TASK, priority: 0 }),
      () => client.changeState(TASK, 0),
      () => client.deleteTask({ taskId: TASK }),
      () => client.appendAttachments(TASK, [ATTACHMENT]),
      () => client.deleteAttachment(TASK, 0, { fileID: 'test-file' }),
      () => client.addComment({ task_id: TASK, content: '测试评论' }),
      () => client.deleteComment({ comment_id: COMMENT })
    ]
    // 对每个入口应用同一个非成员身份并检查统一的拒绝结果。
    for (const call of cases) expect(await call()).toMatchObject({ errCode: 'PERMISSION_DENIED' })
    expect(collection('opendb-task').update).not.toHaveBeenCalled()
    expect(collection('opendb-task').remove).not.toHaveBeenCalled()
    expect(collection('task-comments').remove).not.toHaveBeenCalled()
    expect(collection('opendb-task-logs').add).not.toHaveBeenCalled()
    expect(collection('opendb-task-logs').aggregate).not.toHaveBeenCalled()
  })

  test('普通成员不能删除他人负责的任务，项目管理员也不能删除他人的评论', async () => {
    mockTask({ assignee: 'another-user' })
    expect(await client.deleteTask({ taskId: TASK })).toMatchObject({ errCode: 'PERMISSION_DENIED' })
    mockProject({ managers: [UID], members: [] })
    collection('task-comments').get.mockResolvedValue({ data: [{ user_id: 'another-user', task_id: TASK }] })
    expect(await client.deleteComment({ comment_id: COMMENT })).toMatchObject({ errCode: 'PERMISSION_DENIED' })
  })

  test('状态未变化或附件标识不匹配时不执行写入', async () => {
    mockTask({ status: 0, attachments: [{ fileID: 'stored-file' }] })
    expect(await client.changeState(TASK, 0)).toMatchObject({ errCode: 'STATUS_UNCHANGED' })
    expect(await client.deleteAttachment(TASK, 0, { fileID: 'different-file' })).toMatchObject({ errCode: 'ATTACHMENT_NOT_MATCH' })
    expect(collection('opendb-task').update).not.toHaveBeenCalled()
    expect(collection('opendb-task-logs').add).not.toHaveBeenCalled()
  })

  test('拒绝无效附件批次、文件标识与元数据，不读取任务或写入日志', async () => {
    const cases = [
      [null, '每次可追加 1 至 9 个附件'],
      [[], '每次可追加 1 至 9 个附件'],
      [Array.from({ length: 10 }, () => ATTACHMENT), '每次可追加 1 至 9 个附件'],
      [[null], '参数必须为对象'],
      [[{ url: ATTACHMENT.url }], '附件文件 ID 无效'],
      [[{ ...ATTACHMENT, fileID: ' ' }], '附件文件 ID 无效'],
      [[{ ...ATTACHMENT, url: 'invalid-url' }], '附件 URL 无效'],
      [[{ ...ATTACHMENT, size: -1 }], '附件大小无效'],
      [[{ ...ATTACHMENT, name: '字'.repeat(513) }], '附件 name 无效'],
      [[{ ...ATTACHMENT, path: {} }], '附件 path 无效']
    ]
    // 逐个断言附件输入与错误提示的对应关系，确保先完成参数校验。
    for (const [input, errMsg] of cases) {
      expect(await client.appendAttachments(TASK, input)).toMatchObject({ errCode: 'PARAM_ERROR', errMsg })
    }
    expect(collection('opendb-task').get).not.toHaveBeenCalled()
    expect(collection('opendb-task').update).not.toHaveBeenCalled()
    expect(collection('opendb-task-logs').add).not.toHaveBeenCalled()
  })

  test('事务不可用时保持状态与日志都未写入', async () => {
    mockTask({ title: '旧'.repeat(210), content: '旧'.repeat(20100), priority: 1, order: 1, deadline: 100 })
    // 离线单测运行时不支持事务，逐组验证本可生效的变更均不会单独写入。
    for (const fields of [{ status: 0 }, { status: 2, priority: 0, order: 0, deadline: null }, { status: 0, content: '' }]) {
      expect(await client.updateTask({ id: TASK, ...fields })).toMatchObject({
        errCode: 'UPDATE_TASK_FAILED', errMsg: '任务更新失败'
      })
    }
    const attachments = Array.from({ length: 9 }, (_, i) => ({ fileID: `cloud://fixture-space/notes-${i}.txt`, url: '' }))
    expect(await client.appendAttachments(TASK, attachments)).toMatchObject({
      errCode: 'APPEND_ATTACHMENTS_FAILED', errMsg: '附件保存失败'
    })
    expect(collection('opendb-task').update).not.toHaveBeenCalled()
    expect(collection('opendb-task-logs').add).not.toHaveBeenCalled()
  })

  test('任务列表和计数使用相同项目及状态过滤', async () => {
    const tasks = collection('opendb-task')
    tasks.count.mockResolvedValue({ total: 8 })
    expect(await client.getTaskList({ project_id: PROJECT, status: 0, pageId: '2', pageSize: 5 })).toMatchObject({
      errCode: 0, data: { total: 8, pageId: 2, pageSize: 5 }
    })
    const where = { project_id: PROJECT, status: 0 }
    expect(tasks.get).toHaveBeenCalledWith(expect.objectContaining({ where, skip: 5, limit: 5 }))
    expect(tasks.count).toHaveBeenCalledWith(expect.objectContaining({ where }))
  })

  test('用户动态列表与总数共用项目成员、用户和时间条件', async () => {
    const logs = collection('opendb-task-logs').aggregate
    // stages 是实际提交的聚合阶段，按是否分组分别返回总数和列表样例。
    logs.mockImplementation(({ stages }) => ({ data: stages.some(stage => stage.group)
      ? [{ total: 3 }]
      : [{ _id: 'test-log', user: { _id: 'another-user' }, project: { _id: PROJECT } }] }))
    expect(await client.getUserLogs({ user_id: 'another-user', start_time: 0, end_time: 100, page: 2, pageSize: 2 })).toMatchObject({
      errCode: 0, data: { total: 3, page: 2, pageSize: 2, list: [{ user: { _id: 'another-user' } }] }
    })
    const [list, count] = logs.mock.calls.map(([query]) => query.stages)
    expect(list.slice(0, 5)).toEqual(count.slice(0, 5))
    expect(list[0].match).toMatchObject({ user_id: 'another-user', create_time: expect.any(Object) })
    expect(list[1].lookup).toMatchObject({ from: 'opendb-projects', localField: 'project_id' })
    expect(JSON.stringify(list[4])).toContain(UID)
    expect(list[4]).toMatchObject({ match: { $or: expect.any(Array) } })
    expect(list).toEqual(expect.arrayContaining([{ skip: 2 }, { limit: 2 }]))
    expect(collection('opendb-projects').get).not.toHaveBeenCalled()
  })

  test('项目动态验证成员并将项目约束应用到列表、总数', async () => {
    const logs = collection('opendb-task-logs').aggregate
    logs.mockResolvedValue({ data: [] })
    expect(await client.getProjectLogs({ project_id: PROJECT })).toMatchObject({ errCode: 0, data: { list: [], total: 0 } })
    expect(logs).toHaveBeenCalledTimes(2)
    expect(logs.mock.calls.every(([query]) => query.stages[0].match.project_id === PROJECT)).toBe(true)
  })

  test('查询异常使用稳定消息，客户端响应不包含内部异常', async () => {
    collection('opendb-projects').get.mockRejectedValue(new Error('mock database diagnostic'))
    expect(await client.getTaskList({ project_id: PROJECT })).toMatchObject({
      errCode: 'GET_TASK_LIST_FAILED', errMsg: '获取任务列表失败'
    })
  })
})
