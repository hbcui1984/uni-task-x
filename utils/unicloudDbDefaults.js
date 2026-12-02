// HBuilderX 5.38 在 iOS 和鸿蒙 Vapor 中会把 unicloud-db 的默认属性也生成为必填。
// 在页面显式属性之前绑定，键名与模板一致，便于覆盖分页和加载方式。
export const unicloudDbDefaults = {
	orderby: '',
	'page-data': 'add',
	'page-current': 1,
	'page-size': 20,
	getcount: false,
	gettree: '',
	gettreepath: false,
	startwith: '',
	limitlevel: 10,
	groupby: '',
	'group-field': '',
	distinct: false,
	'page-indistinct': false,
	'foreign-key': '',
	loadtime: 'auto',
	manual: false,
	'ssr-key': '',
}
