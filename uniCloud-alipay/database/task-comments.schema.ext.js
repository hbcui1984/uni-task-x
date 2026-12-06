const { PROJECTS, isProjectMember } = require('project-access')

/** 判断 value 是否为非空字符串 ID。 */
function isId(value) {
	return typeof value === 'string' && value.trim().length > 0
}

/** 拒绝直接发布或删除评论，要求经任务服务执行。 */
async function serverOnly() {
	throw new Error('请通过任务服务发布或删除评论')
}

/** 拒绝直接读取或统计评论，要求经任务查询服务鉴权。 */
function requireTaskReadService() {
	throw new Error('请通过任务查询服务读取评论')
}

module.exports = {
	trigger: {
		beforeRead: requireTaskReadService,
		beforeCount: requireTaskReadService,
		beforeCreate: serverOnly,
		/** 仅允许作者修改单条评论正文。userInfo 提供操作者身份，where 定位评论，updateData 提供拟修改字段。 */
		async beforeUpdate({ userInfo, where, updateData }) {
			const uid = userInfo?.uid
			if (!isId(uid)) throw new Error('请先登录')
			if (!where || Reflect.ownKeys(where).length !== 1 || !isId(where._id)) throw new Error('仅支持编辑单条评论')
			if (!updateData || Reflect.ownKeys(updateData).some(key => key !== 'content')) throw new Error('仅支持修改评论内容')
			const db = uniCloud.database()
			const { data: [comment] } = await db.collection('task-comments').doc(where._id).get()
			// 作者还需具有当前项目访问权限，按评论关联的实际任务确定项目。
			if (comment?.user_id !== uid || !isId(comment.task_id)) throw new Error('评论不存在或无权编辑')
			const { data: [task] } = await db.collection('opendb-task').doc(comment.task_id).get()
			if (!isId(task?.project_id)) throw new Error('评论不存在或无权编辑')
			const { data: [project] } = await db.collection(PROJECTS).doc(task.project_id).get()
			if (!isProjectMember(project, uid)) {
				throw new Error('无权编辑该项目的评论')
			}
		},
		beforeDelete: serverOnly
	}
}
