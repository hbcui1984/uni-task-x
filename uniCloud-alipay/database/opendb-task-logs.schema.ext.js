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
