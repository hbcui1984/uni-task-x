import { createSSRApp } from 'vue'
import App from './App.uvue'
import store from './store/index.js'

/** 创建应用实例并注册全局 Vuex store，供 uni-app x 入口挂载。 */
export function createApp() {
	const app = createSSRApp(App)
	app.use(store)
	return { app }
}
