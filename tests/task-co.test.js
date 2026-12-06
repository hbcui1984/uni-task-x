import { describe, test, expect, beforeEach, vi } from 'vitest'
import { createCollectionMock, installDatabaseMock } from './helpers/db-mock.js'
// stub/uni-id-common 通过 setup.js 中的 Module._resolveFilename hook
// 替代了 task-co 里的 require('uni-id-common')，
// 这里直接 import 它的辅助方法来定制 checkToken 行为。
import { setMockCheckToken, resetMockCheckToken } from './stubs/uni-id-common.js'

const TASK_CO_PATH = '../uniCloud-alipay/cloudfunctions/task-co/index.obj.js'

let taskCo

// 每条用例重新加载任务云对象并恢复默认校验，隔离模块和认证状态。
beforeEach(async () => {
  vi.resetModules()
  const mod = await import(TASK_CO_PATH)
  taskCo = mod.default || mod
  resetMockCheckToken()
})

/**
 * 构造调用云对象方法所需的默认请求上下文。
 * @param {Object} overrides 当前测试需要替换的数据库、认证或请求字段。
 */
function buildCtx(overrides = {}) {
  return {
    db: globalThis.uniCloud.database(),
    /** 返回测试固定的客户端环境。 */
    getClientInfo: () => ({ platform: 'web', os: 'mac', deviceId: 'test-device' }),
    /** 返回可由认证替身直接识别为用户 ID 的测试令牌。 */
    getUniIdToken: () => 'mock-uid-001',
    /** 让上下文模拟未传入额外方法参数。 */
    getParams: () => [],
    /** 返回请求体为空对象的测试 HTTP 元数据。 */
    getHttpInfo: () => ({ body: '{}' }),
    userInfo: { uid: 'mock-uid-001' },
    ...overrides
  }
}

/**
 * 安装任务查询集合及可通过成员校验的固定项目记录。
 * @param {Object} tasks 当前用例作为默认集合使用的任务查询替身。
 */
function installTaskListFixture(tasks) {
  installDatabaseMock({
    defaultCollection: tasks,
    collectionsByName: {
      'opendb-projects': createCollectionMock({ get: { data: [{ _id: 'p1', members: ['mock-uid-001'] }] } })
    }
  })
}

describe('task-co _before', () => {
  test('缺少 token 时抛 TOKEN_INVALID', async () => {
    const ctx = buildCtx({ /* 模拟当前请求未携带令牌。 */ getUniIdToken: () => null })
    await expect(taskCo._before.call(ctx)).rejects.toMatchObject({
      errCode: 'TOKEN_INVALID'
    })
  })

  test('token 校验失败时抛对应错误', async () => {
    setMockCheckToken(async () => ({ errCode: 'TOKEN_EXPIRED', errMsg: 'expired' }))
    const ctx = buildCtx()
    await expect(taskCo._before.call(ctx)).rejects.toMatchObject({
      errCode: 'TOKEN_EXPIRED'
    })
  })

  test('token 有效时把 uid 挂到 this.userInfo', async () => {
    const ctx = buildCtx()
    await taskCo._before.call(ctx)
    expect(ctx.userInfo).toEqual({ uid: 'mock-uid-001' })
    expect(ctx.db).toBeDefined()
  })
})

describe('task-co getTaskList', () => {
  test('缺少 project_id 返回 PARAM_ERROR', async () => {
    const ctx = buildCtx()
    const res = await taskCo.getTaskList.call(ctx, {})
    expect(res).toMatchObject({ errCode: 'PARAM_ERROR' })
  })

  test('正常查询返回列表与分页元信息', async () => {
    const fakeTasks = [
      { _id: 't1', title: '任务1', status: 0 },
      { _id: 't2', title: '任务2', status: 1 }
    ]
    const collection = createCollectionMock({
      get: { data: fakeTasks },
      count: { total: 2 }
    })
    installTaskListFixture(collection)

    const ctx = buildCtx({ db: globalThis.uniCloud.database() })
    const res = await taskCo.getTaskList.call(ctx, {
      project_id: 'p1',
      pageId: 2,
      pageSize: 5
    })

    expect(res.errCode).toBe(0)
    expect(res.data.list).toEqual(fakeTasks)
    expect(res.data.total).toBe(2)
    expect(res.data.pageId).toBe(2)
    expect(res.data.pageSize).toBe(5)

    // 校验分页参数被正确传递
    expect(collection.__calls.skip).toContainEqual([5]) // (2-1) * 5
    expect(collection.__calls.limit).toContainEqual([5])

    // 校验 where 条件
    const lastWhere = collection.__calls.where[collection.__calls.where.length - 1][0]
    expect(lastWhere).toMatchObject({ project_id: 'p1' })
  })

  test('附带 status / assignee 时拼接到 where 条件', async () => {
    const collection = createCollectionMock({
      get: { data: [] },
      count: { total: 0 }
    })
    installTaskListFixture(collection)

    const ctx = buildCtx({ db: globalThis.uniCloud.database() })
    await taskCo.getTaskList.call(ctx, {
      project_id: 'p1',
      status: 2,
      assignee: 'user-x'
    })

    const where = collection.__calls.where[0][0]
    expect(where).toEqual({ project_id: 'p1', status: 2, assignee: 'user-x' })
  })
})
