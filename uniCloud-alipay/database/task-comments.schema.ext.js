function isId(value) {
	return typeof value === 'string' && value.trim().length > 0
}

async function serverOnly() {
	throw new Error('请通过任务服务发布或删除评论')
}

function requireTaskReadService() {
	throw new Error('请通过任务查询服务读取评论')
}

module.exports = {
	trigger: {
		beforeRead: requireTaskReadService,
		beforeCount: requireTaskReadService,
		beforeCreate: serverOnly,
		async beforeUpdate({ userInfo, where, updateData }) {
			const uid = userInfo?.uid
			if (!isId(uid)) throw new Error('请先登录')
			if (!where || Reflect.ownKeys(where).length !== 1 || !isId(where._id)) throw new Error('仅支持编辑单条评论')
			if (!updateData || Reflect.ownKeys(updateData).some(key => key !== 'content')) throw new Error('仅支持修改评论内容')
			const db = uniCloud.database()
			const { data: [comment] } = await db.collection('task-comments').doc(where._id).get()
			if (comment?.user_id !== uid || !isId(comment.task_id)) throw new Error('评论不存在或无权编辑')
			const { data: [task] } = await db.collection('opendb-task').doc(comment.task_id).get()
			if (!isId(task?.project_id)) throw new Error('评论不存在或无权编辑')
			const { data: [project] } = await db.collection('opendb-projects').doc(task.project_id).get()
			if (![project?.managers, project?.members].some(list => Array.isArray(list) && list.includes(uid))) {
				throw new Error('无权编辑该项目的评论')
			}
		},
		beforeDelete: serverOnly
	}
}
