/**
 * 性能优化工具类
 */
class PerformanceUtils {
  /**
   * 防抖函数
   * @param {Function} func 要防抖的函数
   * @param {number} wait 等待时间（毫秒）
   * @param {boolean} immediate 是否立即执行
   * @returns {Function} 防抖后的函数
   */
  debounce(func, wait = 300, immediate = false) {
    let timeout
    /** 用本次 args 触发防抖调度，并保留调用时的 this。 */
    return function executedFunction(...args) {
      /** 结束当前防抖窗口，仅在非立即模式下执行最后一次调用。 */
      const later = () => {
        timeout = null
        if (!immediate) func.apply(this, args)
      }
      const callNow = immediate && !timeout
      clearTimeout(timeout)
      timeout = setTimeout(later, wait)
      // 立即模式只执行防抖窗口内的首次调用。
      if (callNow) func.apply(this, args)
    }
  }

  /**
   * 节流函数
   * @param {Function} func 要节流的函数
   * @param {number} limit 限制时间（毫秒）
   * @returns {Function} 节流后的函数
   */
  throttle(func, limit = 300) {
    let inThrottle
    /** 将本次 args 转给被节流函数，仅在节流窗口外执行。 */
    return function executedFunction(...args) {
      // 窗口内的后续调用直接忽略，间隔结束后才允许下一次执行。
      if (!inThrottle) {
        func.apply(this, args)
        inThrottle = true
        setTimeout(() => inThrottle = false, limit)
      }
    }
  }

  /**
   * 图片懒加载
   * @param {string} src 图片地址
   * @param {string} placeholder 预留的占位图地址，当前实现未读取。
   * @returns {Promise} 图片加载Promise
   */
  lazyLoadImage(src, placeholder = '/static/placeholder.png') {
    // 将图片事件转换成 Promise，resolve 返回原地址，reject 传递加载错误。
    return new Promise((resolve, reject) => {
      const img = new Image()
      // 读取成功后将原地址交给调用方。
      img.onload = () => resolve(src)
      // 图片加载失败时以统一错误结束。
      img.onerror = () => reject(new Error('图片加载失败'))
      img.src = src
    })
  }

  /**
   * 批量图片预加载
   * @param {Array<string>} urls 图片URL数组
   * @returns {Promise} 每张图片的加载结果，包含失败项。
   */
  preloadImages(urls) {
    const promises = urls.map(url => this.lazyLoadImage(url))
    return Promise.allSettled(promises)
  }

  /**
   * 虚拟滚动计算
   * @param {number} totalCount 总数量
   * @param {number} itemHeight 每项高度
   * @param {number} containerHeight 容器高度
   * @param {number} scrollTop 滚动位置
   * @param {number} buffer 缓冲区大小
   * @returns {Object} 虚拟滚动信息
   */
  calculateVirtualScroll(totalCount, itemHeight, containerHeight, scrollTop, buffer = 5) {
    const visibleCount = Math.ceil(containerHeight / itemHeight)
    const startIndex = Math.max(0, Math.floor(scrollTop / itemHeight) - buffer)
    const endIndex = Math.min(totalCount - 1, startIndex + visibleCount + buffer * 2)
    
    return {
      startIndex,
      endIndex,
      visibleCount,
      totalHeight: totalCount * itemHeight,
      offsetY: startIndex * itemHeight
    }
  }

  /**
   * 内存使用监控
   * @returns {Object} 内存使用信息
   */
  getMemoryUsage() {
    // #ifdef H5
    // 仅浏览器暴露堆统计时返回实际值，其他环境用零值占位。
    if (performance.memory) {
      return {
        used: performance.memory.usedJSHeapSize,
        total: performance.memory.totalJSHeapSize,
        limit: performance.memory.jsHeapSizeLimit
      }
    }
    // #endif
    
    return {
      used: 0,
      total: 0,
      limit: 0
    }
  }

  /**
   * 性能监控
   * @param {string} name 监控名称
   * @param {Function} fn 要监控的函数
   * @returns {Promise} 函数执行结果
   */
  async measurePerformance(name, fn) {
    const startTime = performance.now()
    const startMemory = this.getMemoryUsage()
    
    try {
      const result = await fn()
      const endTime = performance.now()
      const endMemory = this.getMemoryUsage()
      
      console.log(`Performance [${name}]:`, {
        duration: `${(endTime - startTime).toFixed(2)}ms`,
        memory: {
          used: `${((endMemory.used - startMemory.used) / 1024 / 1024).toFixed(2)}MB`,
          total: `${(endMemory.total / 1024 / 1024).toFixed(2)}MB`
        }
      })
      
      return result
    } catch (error) {
      const endTime = performance.now()
      console.error(`Performance [${name}] failed:`, {
        duration: `${(endTime - startTime).toFixed(2)}ms`,
        error: error.message
      })
      throw error
    }
  }

  /**
   * 数据分页
   * @param {Array} data 原始数据
   * @param {number} page 页码（从1开始）
   * @param {number} pageSize 每页大小
   * @returns {Object} 分页结果
   */
  paginate(data, page = 1, pageSize = 20) {
    const startIndex = (page - 1) * pageSize
    const endIndex = startIndex + pageSize
    const total = data.length
    const totalPages = Math.ceil(total / pageSize)
    
    return {
      data: data.slice(startIndex, endIndex),
      pagination: {
        page,
        pageSize,
        total,
        totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1
      }
    }
  }

  /**
   * 创建带容量和有效期检查的内存缓存。
   * @param {number} maxSize 最大条目数，达到上限时淘汰最早插入的条目。
   */
  createCache(maxSize = 100) {
    const cache = new Map()
    
    return {
      /** 直接读取 key 对应的原始缓存记录，不检查过期。 */
      get(key) {
        return cache.get(key)
      },
      /**
       * 写入一条带过期时刻的缓存记录。
       * @param {string} key 缓存记录的键。
       * @param {*} value 需要缓存的值。
       * @param {number} ttl 有效时长（毫秒），默认五分钟。
       */
      set(key, value, ttl = 5 * 60 * 1000) { // 默认5分钟过期
        // 容量已满时先移除最早插入的记录，为本次写入腾出空间。
        if (cache.size >= maxSize) {
          const firstKey = cache.keys().next().value
          cache.delete(firstKey)
        }
        
        cache.set(key, {
          value,
          expireAt: Date.now() + ttl
        })
      },
      /** 检查 key 是否有有效记录，遇到过期记录时顺手删除。 */
      has(key) {
        const item = cache.get(key)
        if (!item) return false
        
        // 过期项不算命中，并释放占用的缓存位置。
        if (Date.now() > item.expireAt) {
          cache.delete(key)
          return false
        }
        
        return true
      },
      /** 删除 key 对应的记录，并返回是否存在该记录。 */
      delete(key) {
        return cache.delete(key)
      },
      /** 清除所有缓存记录。 */
      clear() {
        cache.clear()
      },
      /** 获取当前记录数，包含尚未移除的过期项。 */
      size() {
        return cache.size
      }
    }
  }

  /**
   * 创建按入队顺序启动请求的队列，并限制同时运行的数量。
   * @param {number} maxConcurrent 允许并行执行的请求数上限。
   */
  createRequestQueue(maxConcurrent = 3) {
    const queue = []
    let running = 0
    
    /** 占用空闲并发位置执行队首请求，结束后继续处理积压项。 */
    const processQueue = async () => {
      // 并发已满或没有待执行请求时，等待入队或完成事件再触发。
      if (running >= maxConcurrent || queue.length === 0) {
        return
      }
      
      const { request, resolve, reject } = queue.shift()
      running++
      
      try {
        const result = await request()
        resolve(result)
      } catch (error) {
        reject(error)
      } finally {
        // 无论请求成功还是失败，都释放位置供下一项使用。
        running--
        processQueue()
      }
    }
    
    return {
      /** 将 request 请求函数入队，并返回携带该请求结果的 Promise。 */
      add(request) {
        // 保存 resolve 和 reject，使队列能在请求实际结束时结算此次调用。
        return new Promise((resolve, reject) => {
          queue.push({ request, resolve, reject })
          processQueue()
        })
      },
      /** 获取尚未开始执行的请求数量。 */
      getQueueLength() {
        return queue.length
      },
      /** 获取当前占用并发位置的请求数量。 */
      getRunningCount() {
        return running
      }
    }
  }
}

// 创建单例实例
const performanceUtils = new PerformanceUtils()

export default performanceUtils 