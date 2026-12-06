/** 拦截直接读取、统计和写入任务动态，由服务端统一鉴权和记账。 */
function serverOnly() {
	throw new Error('任务动态由服务端读取和记录')
}

module.exports = {
	trigger: {
		beforeRead: serverOnly,
		beforeCount: serverOnly,
		beforeCreate: serverOnly,
		beforeUpdate: serverOnly,
		beforeDelete: serverOnly
	}
}
