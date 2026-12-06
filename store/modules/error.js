export default {
    namespaced: true,
    state: {
        logs: []
    },
    mutations: {
        /** 将新日志 log 插到错误模块状态 state 的日志列表顶部。 */
        ADD_ERROR_LOG: (state, log) => {
            state.logs.unshift(log)
        },
        /** 就地清空错误模块状态 state 中的日志列表。 */
        CLEAR_ERROR_LOG: (state) => {
            state.logs.splice(0)
        }
    },
    actions: {
        /**
         * 规范化日志路由后将它加入错误列表，原地更新日志的 route 字段。
         * @param {Object} context 提供 commit 的 Vuex 动作上下文。
         * @param {Object} log 待记录的错误及其可选页面路由。
         */
        add({
            commit
        }, log) {
            // 调用方未提供路由时，优先用页面栈顶部的当前路由补齐。
            if (!log.route) {
                const pages = getCurrentPages()
                if (pages.length) {
                    log.route = pages[pages.length - 1].route
                }
            }
            log.route = '/' + (log.route || '')
            commit('ADD_ERROR_LOG', log)
        },
        /** 通过 Vuex 动作上下文中的 commit 清空全部错误日志。 */
        clear({
            commit
        }) {
            commit('CLEAR_ERROR_LOG')
        }
    }
}
