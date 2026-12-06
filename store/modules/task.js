import { createLRUCache } from '@/utils/lruCache'

export default {
  namespaced: true,
  state: {
    // 任务列表缓存 - 使用LRU缓存，最多100项，5分钟过期，持久化到本地
    taskCache: createLRUCache({
      max: 100,
      ttl: 5 * 60 * 1000,
      storage: 'local',
      storageKey: 'task_cache'
    }),
    // 项目成员缓存 - 10分钟过期
    memberCache: createLRUCache({
      max: 50,
      ttl: 10 * 60 * 1000,
      storage: 'local',
      storageKey: 'member_cache'
    }),
    // 分组缓存 - 5分钟过期
    groupCache: createLRUCache({
      max: 50,
      ttl: 5 * 60 * 1000,
      storage: 'local',
      storageKey: 'group_cache'
    }),
    // 当前项目ID
    currentProjectId: null,
    // 加载状态
    loading: false,
    // 错误信息
    error: null
  },
  
  mutations: {
    /** 将任务模块状态 state 的加载标记设为 loading。 */
    SET_LOADING(state, loading) {
      state.loading = loading
    },
    /** 在任务模块状态 state 中记录 error，传入 null 时清除旧错误。 */
    SET_ERROR(state, error) {
      state.error = error
    },
    /** 将当前项目标识 projectId 写入任务模块状态 state。 */
    SET_CURRENT_PROJECT(state, projectId) {
      state.currentProjectId = projectId
    },
    /**
     * 将项目任务列表写入 LRU 缓存，由缓存处理过期和容量限制。
     * @param {Object} state 任务模块状态，持有任务缓存。
     * @param {Object} payload 以 projectId 为缓存键，tasks 为该项目的任务列表。
     */
    CACHE_TASKS(state, { projectId, tasks }) {
      state.taskCache.set(projectId, tasks)
    },
    /**
     * 将项目成员列表写入缓存。
     * @param {Object} state 任务模块状态，持有成员缓存。
     * @param {Object} payload 以 projectId 为缓存键，members 为该项目的成员列表。
     */
    CACHE_MEMBERS(state, { projectId, members }) {
      state.memberCache.set(projectId, members)
    },
    /**
     * 将项目分组列表写入缓存。
     * @param {Object} state 任务模块状态，持有分组缓存。
     * @param {Object} payload 以 projectId 为缓存键，groups 为该项目的分组列表。
     */
    CACHE_GROUPS(state, { projectId, groups }) {
      state.groupCache.set(projectId, groups)
    },
    /**
     * 在已缓存的项目任务列表中合并单个任务的字段更新。
     * @param {Object} state 任务模块状态，持有任务缓存。
     * @param {Object} payload projectId 定位项目列表，taskId 定位任务，updates 是待合并的字段。
     */
    UPDATE_TASK(state, { projectId, taskId, updates }) {
      const tasks = state.taskCache.get(projectId)
      // 只有现成列表才可局部更新，命中目标任务后才写回缓存。
      if (tasks) {
        const taskIndex = tasks.findIndex(task => task._id === taskId)
        if (taskIndex !== -1) {
          tasks[taskIndex] = { ...tasks[taskIndex], ...updates }
          state.taskCache.set(projectId, tasks)
        }
      }
    },
    /**
     * 将新任务插到已有项目缓存列表的头部。
     * @param {Object} state 任务模块状态，持有任务缓存。
     * @param {Object} payload projectId 定位项目列表，task 是新建任务记录。
     */
    ADD_TASK(state, { projectId, task }) {
      const tasks = state.taskCache.get(projectId)
      // 只向已加载的列表追加，避免将单条记录当作完整列表缓存。
      if (tasks) {
        tasks.unshift(task)
        state.taskCache.set(projectId, tasks)
      }
    },
    /**
     * 从项目任务缓存中移除指定任务。
     * @param {Object} state 任务模块状态，持有任务缓存。
     * @param {Object} payload projectId 定位项目列表，taskId 指定要移除的任务。
     */
    REMOVE_TASK(state, { projectId, taskId }) {
      const tasks = state.taskCache.get(projectId)
      // 仅在列表中找得到目标时移除并写回，未命中时保留缓存原状。
      if (tasks) {
        const taskIndex = tasks.findIndex(task => task._id === taskId)
        if (taskIndex !== -1) {
          tasks.splice(taskIndex, 1)
          state.taskCache.set(projectId, tasks)
        }
      }
    },
    /**
     * 同时失效任务、成员和分组缓存。
     * @param {Object} state 任务模块状态，持有三个分类的缓存。
     * @param {string} projectId 要清理的项目 ID，省略时清空所有项目。
     */
    CLEAR_CACHE(state, projectId) {
      // 项目已指定时隔离清理范围，否则清空全部分类缓存。
      if (projectId) {
        state.taskCache.delete(projectId)
        state.memberCache.delete(projectId)
        state.groupCache.delete(projectId)
      } else {
        state.taskCache.clear()
        state.memberCache.clear()
        state.groupCache.clear()
      }
    }
  },
  
  actions: {
    /**
     * 读取项目最新的未完成任务列表，优先复用缓存，并维护加载和错误状态。
     * @param {Object} context Vuex 动作上下文，通过 state 读取缓存，通过 commit 更新状态。
     * @param {string} projectId 要加载任务的项目 ID。
     */
    async loadProjectTasks({ commit, state }, projectId) {
      // 尚未选中项目时直接返回空列表，避免无范围查询。
      if (!projectId) return []
      try {
        commit('SET_LOADING', true)
        commit('SET_ERROR', null)

        // 检查缓存 - LRU缓存会自动处理过期
        const cachedTasks = state.taskCache.get(projectId)
        if (cachedTasks) {
          return cachedTasks
        }

        // 从服务器加载数据
        const taskRead = uniCloud.importObject('task-read-co', { customUI: true })
        const limit = 100
        const params = { projectId, openOnly: true, sort: 'created', limit }
        const { data, total } = await taskRead.queryTasks({ ...params, includeTotal: true })
        // created 按时间升序，取末页后反转，保留原来的最新任务列表。
        const rows = total > limit ? (await taskRead.queryTasks({ ...params, offset: total - limit })).data : data
        const tasks = rows.reverse()

        commit('CACHE_TASKS', { projectId, tasks })
        return tasks

      } catch (error) {
        commit('SET_ERROR', error.errMsg || error.message)
        throw error
      } finally {
        commit('SET_LOADING', false)
      }
    },

    /**
     * 从缓存或项目云对象读取成员列表。
     * @param {Object} context Vuex 动作上下文，通过 state 读取缓存，通过 commit 写回结果。
     * @param {string} projectId 要读取成员的项目 ID。
     */
    async loadProjectMembers({ commit, state }, projectId) {
      try {
        // 检查缓存 - LRU缓存会自动处理过期
        const cachedMembers = state.memberCache.get(projectId)
        if (cachedMembers) {
          return cachedMembers
        }

        // 从服务器加载
        const projectObj = uniCloud.importObject('project-co')
        const members = await projectObj.getMembersList(projectId)

        commit('CACHE_MEMBERS', { projectId, members })
        return members

      } catch (error) {
        console.error('加载项目成员失败:', error)
        throw error
      }
    },

    /**
     * 从缓存或任务读取云对象获取项目分组列表。
     * @param {Object} context Vuex 动作上下文，通过 state 读取缓存，通过 commit 写回结果。
     * @param {string} projectId 要读取分组的项目 ID。
     */
    async loadProjectGroups({ commit, state }, projectId) {
      // 没有项目范围时不请求分组。
      if (!projectId) return []
      try {
        // 检查缓存 - LRU缓存会自动处理过期
        const cachedGroups = state.groupCache.get(projectId)
        if (cachedGroups) {
          return cachedGroups
        }

        // 从服务器加载
        const taskRead = uniCloud.importObject('task-read-co', { customUI: true })
        const { data: groups } = await taskRead.queryGroups({ projectId })

        commit('CACHE_GROUPS', { projectId, groups })
        return groups

      } catch (error) {
        console.error('加载项目分组失败:', error)
        throw error
      }
    },
    
    /**
     * 请求变更任务状态，调用正常返回后同步已有缓存，不检查响应中的业务错误码。
     * @param {Object} context Vuex 动作上下文，通过 commit 更新缓存。
     * @param {Object} payload projectId 定位缓存列表，taskId 定位云端任务，status 是目标状态。
     */
    async updateTaskStatus({ commit }, { projectId, taskId, status }) {
      try {
        const taskObj = uniCloud.importObject('task-co')
        await taskObj.changeState(taskId, status)
        
        commit('UPDATE_TASK', { 
          projectId, 
          taskId, 
          updates: { status } 
        })
        
        return true
      } catch (error) {
        console.error('更新任务状态失败:', error)
        throw error
      }
    },
    
    /**
     * 请求创建任务，将云对象的原始响应加入已缓存的项目列表并返回给调用方。
     * @param {Object} context Vuex 动作上下文，通过 commit 写入缓存。
     * @param {Object} payload projectId 定位缓存列表，taskData 是云端创建任务所需的字段。
     */
    async createTask({ commit }, { projectId, taskData }) {
      try {
        const taskObj = uniCloud.importObject('task-co')
        const result = await taskObj.addTask(taskData)
        
        commit('ADD_TASK', { projectId, task: result })
        return result
      } catch (error) {
        console.error('创建任务失败:', error)
        throw error
      }
    },
    
    /**
     * 由云对象校验权限并删除任务，成功后从缓存中移除任务。
     * @param {Object} context Vuex 动作上下文，通过 commit 更新缓存。
     * @param {Object} payload projectId 指定所属项目，taskId 指定待删除任务。
     */
    async deleteTask({ commit }, { projectId, taskId }) {
      try {
        const taskObj = uniCloud.importObject('task-co')
        const result = await taskObj.deleteTask({ taskId, project_id: projectId })

        // 云端返回业务错误时停止处理，确保仍存在的任务保留在本地列表中。
        if (result.errCode) {
          throw new Error(result.errMsg || '删除失败')
        }

        commit('REMOVE_TASK', { projectId, taskId })
        return true
      } catch (error) {
        console.error('删除任务失败:', error)
        throw error
      }
    },
    
    /** 使用 Vuex 动作上下文的 commit 将 projectId 设为当前项目。 */
    setCurrentProject({ commit }, projectId) {
      commit('SET_CURRENT_PROJECT', projectId)
    },
    
    /** 使用 Vuex 动作上下文的 commit 清除 projectId 的缓存，省略时清除全部项目。 */
    clearProjectCache({ commit }, projectId) {
      commit('CLEAR_CACHE', projectId)
    }
  },
  
  getters: {
    /** 从任务模块状态 state 读取当前项目的任务，未选项目或缓存未命中时返回空列表。 */
    currentProjectTasks: (state) => {
      if (!state.currentProjectId) return []
      const tasks = state.taskCache.get(state.currentProjectId)
      return tasks || []
    },

    /** 从任务模块状态 state 读取当前项目的成员，未选项目或缓存未命中时返回空列表。 */
    currentProjectMembers: (state) => {
      if (!state.currentProjectId) return []
      const members = state.memberCache.get(state.currentProjectId)
      return members || []
    },

    /** 从任务模块状态 state 读取当前项目的分组，未选项目或缓存未命中时返回空列表。 */
    currentProjectGroups: (state) => {
      if (!state.currentProjectId) return []
      const groups = state.groupCache.get(state.currentProjectId)
      return groups || []
    },

    /**
     * 统计当前项目中状态不是已完成的任务。
     * @param {Object} state Vuex 传入的模块状态，此处通过 getters 间接读取。
     * @param {Object} getters 同模块的 getter 集合，用于读取当前项目任务。
     */
    unfinishedTaskCount: (state, getters) => {
      return getters.currentProjectTasks.filter(task => task.status !== 2).length
    },

    /**
     * 统计截止时间已过且仍未完成的任务。
     * @param {Object} state Vuex 传入的模块状态，此处通过 getters 间接读取。
     * @param {Object} getters 同模块的 getter 集合，用于读取当前项目任务。
     */
    overdueTaskCount: (state, getters) => {
      const now = new Date()
      // 逐项检查 task，仅计入设置了截止时间且超时未完成的任务。
      return getters.currentProjectTasks.filter(task =>
        task.deadline && new Date(task.deadline) < now && task.status !== 2
      ).length
    },

    /** 汇总任务模块状态 state 中任务、成员和分组三类缓存的统计。 */
    cacheStats: (state) => ({
      tasks: state.taskCache.stats(),
      members: state.memberCache.stats(),
      groups: state.groupCache.stats()
    })
  }
}
