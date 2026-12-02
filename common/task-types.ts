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

export type PopupHandle = { open(): void; close(): void }

export type TaskEventChannel = { emit(event: 'refreshData' | 'refreshTaskList'): void }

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
