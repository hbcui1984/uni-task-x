/**
 * add-project action
 *
 * 功能说明：
 * - 创建项目时自动将创建者添加为管理员
 * - 生成项目邀请码
 */
module.exports = {
	/** 在写入前初始化项目。state 提供操作类型、认证信息和待写入数据，event 是框架传入的原始事件，本钩子未使用。 */
	before: async (state, event) => {
		// 此动作只负责创建项目，拒绝在其他集合或写入类型上复用。
		if (state.collection !== 'opendb-projects' || state.type !== 'create') {
			throw new Error('此操作仅支持新建项目')
		}
		// 确保用户已登录
		if (!state.auth || !state.auth.uid) {
			throw new Error('请先登录')
		}

		// 将创建者添加为管理员
		state.newData.managers = [state.auth.uid]
		state.newData.members = []

		// 逐位从大写字母和数字中抽取字符，生成六位邀请码。
		const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
		let inviteCode = ''
		for (let i = 0; i < 6; i++) {
			inviteCode += chars.charAt(Math.floor(Math.random() * chars.length))
		}
		state.newData.invite_code = inviteCode

		// 设置邀请码7天有效期
		state.newData.invite_code_expires = Date.now() + 7 * 24 * 60 * 60 * 1000

		// 设置创建时间
		state.newData.create_time = Date.now()

		// 默认未归档
		state.newData.archived = false
	},

	/** 在写入后转发错误 error 或结果 result。state 和 event 分别是操作状态和原始事件，本钩子未使用。 */
	after: async (state, event, error, result) => {
		if (error) {
			throw error
		}
		return result
	}
}
