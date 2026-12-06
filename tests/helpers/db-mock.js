/**
 * 数据库链式调用 Mock 助手。
 *
 * uniCloud 的 db.collection().where().orderBy().skip().limit().get() 这种链式 API，
 * 用 Proxy 让"任意中间链"都返回自身，只在终结方法（get/count/add/update/remove）返回数据。
 *
 * 用法：
 *   const collection = createCollectionMock({
 *     get: { data: [...] },
 *     count: { total: 5 },
 *     add: { id: 'xxx' }
 *   })
 *   // 然后塞给 uniCloud.database().collection 的实现
 */
import { vi } from 'vitest'

const TERMINAL_METHODS = new Set(['get', 'count', 'add', 'update', 'remove', 'end'])

/**
 * 创建可链式调用且可通过 __calls 检查参数的数据库集合替身。
 * @param {Object} terminalResults 以终结方法名为键的预设返回值。
 */
export function createCollectionMock(terminalResults = {}) {
  const calls = {
    where: [],
    orderBy: [],
    skip: [],
    limit: [],
    doc: [],
    add: [],
    update: [],
    remove: [],
    project: [],
    sort: [],
    match: [],
    lookup: [],
    addFields: []
  }

  const handler = {
    /**
     * 将属性读取映射为内部属性、终结器或链式调用。
     * @param {Object} target 保存调用记录的代理目标对象。
     * @param {string|symbol} prop 访问的属性或方法名。
     */
    get(target, prop) {
      // 直接暴露调用记录，且不生成 then，避免替身被当作 Promise。
      if (prop === '__calls' || prop === 'then') return target[prop]
      // 终结方法消耗链式查询并返回预设数据；缺省时模拟空查询。
      if (TERMINAL_METHODS.has(prop)) {
        /** 记录终结方法收到的 args，并异步返回该方法的测试数据。 */
        const fn = vi.fn(async (...args) => {
          if (calls[prop]) calls[prop].push(args)
          return terminalResults[prop] ?? { data: [] }
        })
        return fn
      }
      // 将中间方法的 args 记入对应列表，并返回原代理以继续链式查询。
      return vi.fn((...args) => {
        if (calls[prop]) calls[prop].push(args)
        return chain
      })
    },
    /**
     * 允许测试给代理目标赋值。
     * @param {Object} target 实际接收写入的对象。
     * @param {string|symbol} prop 要写入的属性名。
     * @param {*} value 要保存的属性值。
     */
    set(target, prop, value) {
      target[prop] = value
      return true
    }
  }

  const target = { __calls: calls }
  const chain = new Proxy(target, handler)
  return chain
}

/**
 * 安装测试用数据库，并返回集合替身以供断言。
 * @param {Object} options 安装选项。
 * @param {Object} options.collectionsByName 按集合名指定的替身映射。
 * @param {Object} options.defaultCollection 未匹配到集合名时返回的替身，缺省时新建空集合替身。
 */
export function installDatabaseMock({ collectionsByName, defaultCollection } = {}) {
  const def = defaultCollection ?? createCollectionMock()
  // 替换全局数据库入口，提供可识别的命令和按集合名分流的查询桩。
  globalThis.uniCloud.database = () => ({
    command: {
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
    },
    /** 用集合名 name 查找专用替身，无匹配时复用默认替身。 */
    collection: (name) => {
      if (collectionsByName && collectionsByName[name]) {
        return collectionsByName[name]
      }
      return def
    }
  })
  return { defaultCollection: def, collectionsByName: collectionsByName || {} }
}
