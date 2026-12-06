/**
 * Vitest 全局 setup：在每个测试文件之前执行。
 *
 * 关键点 1：注入全局 uniCloud
 *   task-co/index.obj.js 顶部 `const db = uniCloud.database()` 在 require 阶段就执行，
 *   全局对象必须早于任何 import 准备好。
 *
 * 关键点 2：拦截 require('uni-id-common')
 *   云函数走 Node 原生 require，vite alias 和 vi.mock 都无法拦截 CJS 内部的 require。
 *   通过 patch Module._resolveFilename，把 'uni-id-common' 重定向到 tests/stubs/。
 */
import { vi, beforeEach } from 'vitest'
import Module from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const STUB_UNI_ID_COMMON = path.resolve(__dirname, './stubs/uni-id-common.js')

const REDIRECTS = {
  'uni-id-common': STUB_UNI_ID_COMMON,
  'project-access': path.resolve(__dirname, '../uniCloud-alipay/cloudfunctions/common/project-access/index.js')
}

const originalResolve = Module._resolveFilename
/**
 * 将指定云模块重定向到测试实现，其余模块沿用 Node 的原生解析。
 * @param {string} request require 请求的模块名或路径。
 * @param {Object} parent 发起 require 的 Node 模块。
 * @param {...*} rest 原生解析器的其他参数，回退时原样转交。
 */
Module._resolveFilename = function (request, parent, ...rest) {
  // 只替换已登记的云模块，保留其他依赖的真实解析行为。
  if (REDIRECTS[request]) {
    return REDIRECTS[request]
  }
  return originalResolve.call(this, request, parent, ...rest)
}

/** 生成不访问数据库的命令桩，用结构化标记保存操作和参数。 */
function createCommandStub() {
  return {
    /** 生成移除字段的命令标记。 */
    remove: () => ({ __op: 'remove' }),
    aggregate: {
      /** 用比较值 v 构造大于等于的聚合命令标记。 */
      gte: (v) => ({ __op: 'gte', v }),
      /** 用比较值 v 构造小于等于的聚合命令标记。 */
      lte: (v) => ({ __op: 'lte', v }),
      /** 将数组表达式和索引组成的 args 保存在取元素命令标记中。 */
      arrayElemAt: (args) => ({ __op: 'arrayElemAt', args })
    }
  }
}

globalThis.uniCloud = {
  /** 给尚未安装集合替身的用例提供最小数据库接口。 */
  database: () => ({
    command: createCommandStub(),
    /** 拒绝默认的集合访问，提醒用例先安装查询替身。 */
    collection: () => {
      throw new Error('uniCloud.database().collection 默认未实现，请在测试中 mock')
    }
  }),
  /** 模拟文件删除成功，同时保留调用记录供用例检查。 */
  deleteFile: vi.fn().mockResolvedValue({ fileList: [] })
}

// 每条用例开始前恢复被替换的方法，隔离上一条用例的副作用。
beforeEach(() => {
  vi.restoreAllMocks()
})
