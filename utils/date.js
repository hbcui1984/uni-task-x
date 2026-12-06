/**
 * 日期格式化工具函数
 */

/**
 * 数字补零
 * @param {number} num 待补零的月、日、小时或分钟数值。
 * @returns {string}
 */
function padZero(num) {
	return num < 10 ? `0${num}` : `${num}`
}

/**
 * 格式化日期为 YYYY-MM-DD
 * @param {Date|number|string} date 待显示的日期对象、毫秒时间戳或可解析的日期字符串。
 * @returns {string}
 */
export function formatDate(date) {
	// 无日期值时保留空白显示。
	if (!date) return ''
	const d = new Date(date)
	const year = d.getFullYear()
	const month = padZero(d.getMonth() + 1)
	const day = padZero(d.getDate())
	return `${year}-${month}-${day}`
}

/**
 * 格式化日期时间为 YYYY-MM-DD HH:mm
 * @param {Date|number|string} date 待显示的日期时间对象、毫秒时间戳或可解析的日期字符串。
 * @returns {string}
 */
export function formatDateTime(date) {
	// 未填写日期时间时保留空白显示。
	if (!date) return ''
	const d = new Date(date)
	const year = d.getFullYear()
	const month = padZero(d.getMonth() + 1)
	const day = padZero(d.getDate())
	const hours = padZero(d.getHours())
	const minutes = padZero(d.getMinutes())
	return `${year}-${month}-${day} ${hours}:${minutes}`
}

/**
 * 格式化为中文日期 M月D日
 * @param {Date|number|string} date 用于提取月份和日期的日期对象、毫秒时间戳或日期字符串。
 * @returns {string}
 */
export function formatDateCN(date) {
	// 未填写日期时保留空白显示。
	if (!date) return ''
	const d = new Date(date)
	return `${d.getMonth() + 1}月${d.getDate()}日`
}

/**
 * 格式化为中文日期时间 M月D日 HH:mm
 * @param {Date|number|string} date 待显示的日期时间对象、毫秒时间戳或可解析的日期字符串。
 * @returns {string}
 */
export function formatDateTimeCN(date) {
	// 未填写日期时间时保留空白显示。
	if (!date) return ''
	const d = new Date(date)
	const month = d.getMonth() + 1
	const day = d.getDate()
	const hours = padZero(d.getHours())
	const minutes = padZero(d.getMinutes())
	return `${month}月${day}日 ${hours}:${minutes}`
}

/**
 * 格式化为时间 HH:mm
 * @param {Date|number|string} date 用于提取小时和分钟的日期对象、毫秒时间戳或日期字符串。
 * @returns {string}
 */
export function formatTime(date) {
	// 未填写时间时保留空白显示。
	if (!date) return ''
	const d = new Date(date)
	const hours = padZero(d.getHours())
	const minutes = padZero(d.getMinutes())
	return `${hours}:${minutes}`
}

/**
 * 格式化为友好的日期标签（今天、昨天、周X、M月D日、YYYY年M月D日）
 * @param {string} dateStr - YYYY-MM-DD 格式的日期字符串
 * @returns {string}
 */
export function formatDateLabel(dateStr) {
	// 没有日期时省略标签。
	if (!dateStr) return ''
	const date = new Date(dateStr)
	const today = new Date()
	const yesterday = new Date(today)
	yesterday.setDate(yesterday.getDate() - 1)

	const todayStr = today.toISOString().split('T')[0]
	const yesterdayStr = yesterday.toISOString().split('T')[0]

	// 今天和昨天优先使用相对日期名称。
	if (dateStr === todayStr) {
		return '今天'
	} else if (dateStr === yesterdayStr) {
		return '昨天'
	} else {
		// 晚于七天前的日期显示星期，未来日期也使用此格式。
		const weekAgo = new Date(today)
		weekAgo.setDate(weekAgo.getDate() - 7)
		if (date > weekAgo) {
			const days = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
			return days[date.getDay()]
		}

		// 同年日期省略年份，跨年则显示完整年月日。
		if (date.getFullYear() === today.getFullYear()) {
			return `${date.getMonth() + 1}月${date.getDate()}日`
		}

		return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
	}
}

export default {
	formatDate,
	formatDateTime,
	formatDateCN,
	formatDateTimeCN,
	formatTime,
	formatDateLabel
}
