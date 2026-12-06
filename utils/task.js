/**
 * 任务相关工具函数
 */

import { themeColors } from '@/common/theme.js'
import { priorityColors } from '@/common/color-tokens.js'

/**
 * 优先级颜色配置，与生成的 CSS 变量共用同一份色板。
 * JS 侧使用此常量，CSS 侧使用 var(--priority-N-color / --priority-N-bg)
 */
export const PRIORITY_COLORS = priorityColors

/**
 * 优先级映射
 */
export const PRIORITY_MAP = {
	0: '较低',
	1: '普通',
	2: '较高',
	3: '最高'
}

/**
 * 优先级选项（用于下拉框等）
 */
export const PRIORITY_OPTIONS = Object.entries(PRIORITY_MAP).map(([value, text]) => ({ value: Number(value), text }))

const imageExtension = /^(jpg|jpeg|png|gif|webp|bmp|svg)$/i

/**
 * 按附件扩展名判断是否属于支持的图片类型。
 * @param {string} extension 不带点的文件扩展名，匹配时忽略大小写。
 */
export function isImageExtension(extension) {
	return imageExtension.test(extension)
}

/**
 * 任务状态映射
 */
export const STATUS_MAP = {
	0: '未开始',
	1: '进行中',
	2: '已完成'
}

/**
 * 获取优先级文本
 * @param {number} priority 优先级值
 * @returns {string}
 */
export function getPriorityText(priority) {
	return PRIORITY_MAP[priority] || '普通'
}

/**
 * 获取状态文本
 * @param {number} status 状态值
 * @returns {string}
 */
export function getStatusText(status) {
	return STATUS_MAP[status] || '未开始'
}

/**
 * 格式化截止日期为友好文本
 * @param {Date|number|string} deadline 截止日期
 * @returns {string}
 */
export function formatDeadline(deadline) {
	// 没有截止日期时不显示标签。
	if (!deadline) return ''
	const date = new Date(deadline)
	const today = new Date()
	today.setHours(0, 0, 0, 0)
	const target = new Date(date)
	target.setHours(0, 0, 0, 0)

	const diffDays = Math.ceil((target - today) / (1000 * 60 * 60 * 24))

	// 按日历日区分逾期、今天、明天和一周内的截止时间。
	if (diffDays < 0) return `已逾期${Math.abs(diffDays)}天`
	if (diffDays === 0) return '今天'
	if (diffDays === 1) return '明天'
	if (diffDays <= 7) return `${diffDays}天后`

	// 超过七天改用具体日期，仅在跨年时额外显示年份。
	const month = date.getMonth() + 1
	const day = date.getDate()
	if (date.getFullYear() === today.getFullYear()) {
		return `${month}月${day}日`
	}
	return `${date.getFullYear()}年${month}月${day}日`
}

/**
 * 判断任务是否已逾期
 * @param {Date|number|string} deadline 截止日期
 * @returns {boolean}
 */
export function isOverdue(deadline) {
	// 未设截止日期的任务不算逾期，已设置则按日比较。
	if (!deadline) return false
	const today = new Date()
	today.setHours(0, 0, 0, 0)
	const target = new Date(deadline)
	target.setHours(0, 0, 0, 0)
	return target < today
}

/**
 * 根据名字生成头像背景颜色
 * @param {string} name 名字
 * @returns {string} 颜色值
 */
export function getAvatarColor(name) {
	// 无名用户使用当前主题主色，有名用户从固定色板选色。
	if (!name) return themeColors.value.primary
	const colors = [
		'#f56a00', '#7265e6', '#ffbf00', '#00a2ae',
		'#87d068', '#108ee9', '#722ed1', '#eb2f96'
	]
	let hash = 0
	// 将姓名中的每个字符累积到哈希，保证相同姓名选到同一颜色。
	for (let i = 0; i < name.length; i++) {
		hash = name.charCodeAt(i) + ((hash << 5) - hash)
	}
	return colors[Math.abs(hash) % colors.length]
}

/**
 * 获取头像显示文本（取名字第一个字符）
 * @param {string} name 名字
 * @returns {string}
 */
export function getAvatarText(name) {
	// 无名用户用问号占位，避免头像留空。
	if (!name) return '?'
	return name.substring(0, 1).toUpperCase()
}

export default {
	PRIORITY_MAP,
	PRIORITY_OPTIONS,
	STATUS_MAP,
	getPriorityText,
	getStatusText,
	formatDeadline,
	isOverdue,
	getAvatarColor,
	getAvatarText
}
