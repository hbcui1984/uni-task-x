export type TaskUser = {
	_id: string
	nickname?: string
}

export type TaskGroup = {
	_id: string
	name: string
	order?: number
}

export type ProjectMemberIds = {
	members?: string[] | null
	managers?: string[] | null
}

export type ProjectPageOptions = Record<string, unknown> & { id?: string; name?: string }

export type PickerValueEvent<T> = { detail: { value: T } }

/** 弹窗实例的最小接口。open 显示弹窗，close 关闭弹窗。 */
export type PopupHandle = { open(): void; close(): void }

/** 任务页的事件通道。emit 将 event 指定的数据或任务列表刷新通知发送给另一页。 */
export type TaskEventChannel = { emit(event: 'refreshData' | 'refreshTaskList'): void }

/** 页面实例的最小接口。getOpenerEventChannel 尝试获取与打开方页面之间的通道。 */
export type TaskPageProxy = { getOpenerEventChannel?(): TaskEventChannel | undefined }

export type TaskPageError = { errMsg?: string; message?: string; errCode?: string | number }

export type TaskAttachment = {
	url: string
	fileID?: string
	path?: string
	name?: string
	extname?: string
	size?: number
}
