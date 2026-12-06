const { USER_STATUS } = require('../../common/constants')
const { isActiveSession } = require('uni-id-common')

const USERS = 'uni-id-users'
const PROJECTS = 'opendb-projects'
const COMMENTS = 'task-comments'
const MAX_PROJECTS = 20
const MAX_COMMENT_DELETES = 20

const soleManager = {
  errCode: 'ACCOUNT_CLOSE_SOLE_MANAGER',
  errMsg: '你是至少一个项目（含已归档项目）的唯一有效管理员。请先在项目成员管理中指定其他管理员，或删除该项目，再重试注销。'
}
const tooManyProjects = {
  errCode: 'ACCOUNT_CLOSE_TOO_MANY_PROJECTS',
  errMsg: '关联项目过多，无法一次性注销。请先请项目管理员移除你，或在移交项目后请其移除你，再重试。'
}
const unavailable = {
  errCode: 'ACCOUNT_CLOSE_RETRY',
  errMsg: '暂时无法确认注销结果，请稍后重试。'
}

/** 判断账号记录 user 是否正常，兼容未写状态字段的旧数据。 */
function active (user) {
  return user && (user.status === undefined || user.status === USER_STATUS.NORMAL)
}

/** 在数据库或事务 database 中用命令 cmd 查询 uid 的项目名册，并确认注销后仍有可用管理员。 */
async function roster (database, cmd, uid) {
  const { data } = await database.collection(PROJECTS).where(cmd.or([
    { managers: cmd.in([uid]) }, { members: cmd.in([uid]) }
  ])).field({ _id: true, managers: true, members: true }).limit(MAX_PROJECTS + 1).get()
  // 多取一条用于识别超限，避免只清理部分名册。
  if (data.length > MAX_PROJECTS) return { error: tooManyProjects }
  // 逐个检查关联项目（含已归档项目），仅对用户实际管理的项目核实接任人。
  for (const project of data) {
    // 旧数据可能将唯一管理员存为标量，同样阻止直接注销。
    if (project.managers === uid) return { error: soleManager }
    if (!Array.isArray(project.managers) || !project.managers.includes(uid)) continue
    const other = [...new Set(project.managers.filter(id => typeof id === 'string' && id.trim() && id !== uid))]
    if (!other.length) return { error: soleManager }
    const { data: managers } = await database.collection(USERS).where(cmd.and([
      { _id: cmd.in(other) }, cmd.or([{ status: USER_STATUS.NORMAL }, { status: cmd.exists(false) }])
    ])).field({ status: true }).limit(1).get()
    // 名册上存在其他 ID 不代表账号可用，必须确认至少一位仍有效。
    if (!active(managers[0])) return { error: soleManager }
  }
  return { projects: data }
}

/**
 * 注销当前会话的账号，撤销令牌并清理项目成员关系及少量评论。
 * @tutorial https://uniapp.dcloud.net.cn/uniCloud/uni-id-pages.html#close-account
 * @returns {Object} 成功时返回零错误码，失败时返回对应业务错误。
 */
module.exports = async function () {
  const { uid } = this.authInfo
  const token = this.getUniversalUniIdToken()
  const db = uniCloud.database()
  const cmd = db.command
  let transaction
  try {
    // 常见的移交或项目数量限制先在事务外检查，减少无效的事务开销。
    const preflight = await roster(db, cmd, uid)
    if (preflight.error) return preflight.error

    transaction = await db.startTransaction()
    const userDoc = transaction.collection(USERS).doc(uid)
    const { data } = await userDoc.get()
    const user = Array.isArray(data) ? data[0] : data
    // 以事务内账号状态及本次请求的原令牌复核会话，失效则回滚。
    if (!isActiveSession(user, token, this.authInfo.iat)) {
      await transaction.rollback()
      return { errCode: 'uni-id-check-token-failed' }
    }

    // 与创建项目、授予项目角色共写用户文档。后续的名册检查与移除在同一事务内。
    const tombstone = { status: USER_STATUS.CLOSED, token: [], valid_token_date: Date.now() }
    // 模板用 role: 'admin' 判断是否已初始化，关闭最后一位系统管理员也不能重新开放公开初始化。
    if (Array.isArray(user.role) && user.role.includes('admin')) tombstone.role = ['admin']
    const { updated } = await userDoc.set(tombstone)
    if (updated !== 1) throw new Error('未确认账号关闭写入')
    const { projects, error } = await roster(transaction, cmd, uid)
    // 写入账号后复核名册，受并发影响而不再满足条件时一并回滚账号变更。
    if (error) {
      await transaction.rollback()
      return error
    }

    // 逐个项目从角色名单移除注销账号，并兼容旧的标量成员字段。
    for (const project of projects) {
      const patch = {}
      if (Array.isArray(project.managers) && project.managers.includes(uid)) patch.managers = cmd.pull(uid)
      if (Array.isArray(project.members) && project.members.includes(uid)) patch.members = cmd.pull(uid)
      if (project.members === uid) patch.members = cmd.set([])
      if (!Object.keys(patch).length) continue
      const { updated } = await transaction.collection(PROJECTS).doc(project._id).update(patch)
      if (updated !== 1) throw new Error('未确认项目成员写入')
    }

    const comments = transaction.collection(COMMENTS)
    const { data: authored } = await comments.where({ user_id: uid }).field({ _id: true, user_id: true })
      .limit(MAX_COMMENT_DELETES + 1).get()
    // 小批量按作者 UID 删除。大批量由评论读取服务统一隐藏，避免注销事务超时。
    if (authored.length <= MAX_COMMENT_DELETES) {
      // 删除每条评论前确认作者仍是当前账号，再检查本次写入确实生效。
      for (const comment of authored) {
        if (comment.user_id !== uid) continue
        const { deleted } = await comments.doc(comment._id).remove()
        if (deleted !== 1) throw new Error('未确认评论删除')
      }
    }

    await transaction.commit()
    return { errCode: 0 }
  } catch (e) {
    if (transaction) {
      try { await transaction.rollback() } catch (_) { /* 提交结果不确定或事务已结束 */ }
    }
    return unavailable
  }
}
