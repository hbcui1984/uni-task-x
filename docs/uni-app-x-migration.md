# uni-app x 迁移与验收

本项目的前端使用 Vue 3 组合式 API，App 使用蒸汽字节码，Web 使用 HBuilderX 的 uni-app x Web 渲染器。验证版本为 HBuilderX `5.38.2026112503-alpha`。认证前端基于官方 `uni-id-pages-x@2.0.4`，支付宝云继续使用项目原有的 `uni-id-co` 和数据库。参考 [DCloud 升级指南](https://doc.dcloud.net.cn/uni-app-x/uniapptox.html) 和 [页面脚本语言说明](https://doc.dcloud.net.cn/uni-app-x/vue/#lang)。

## 逐步迁移

| 顺序 | 先改的文件 | 验收动作 |
| --- | --- | --- |
| 1. 入口 | `manifest.json` 指定 Vapor、bytecode、样式隔离 2.0 和默认 TS。`index.html` 的 `/main` 加载 `main.ts`，由 `App.uvue` 初始化 | 检查首屏可见、入口只挂载一次。分别读取 Web 与 App 的编译模式 |
| 2. 页面和布局 | 先迁 `pages/opendb-projects/list.uvue`、`add.uvue`、`components/CustomNavBar/CustomNavBar.uvue` 和 `windows/topWindow.uvue`。同步更新显式 `import`，`pages.json` 保留无后缀路径 | 桌面点“新建项目”，校验项目名，提交后返回并只刷新一次。在窄屏复测返回 |
| 3. 业务功能 | 依次接入项目设置、成员和邀请，再接任务列表、详情和表单，最后接我的任务、归档、动态和个人中心 | 以稳定业务 ID 核对导航、筛选、权限、增删改和返回。检查优先级 `0`、成员切换失败及未保存草稿 |
| 4. 认证 | 将 `pages.json` 的 `uniIdRouter.loginPage` 和账号入口指向 `uni_modules/uni-id-pages-x`。登录、注册、资料、找回密码和登出共用 `store.uts` | 匿名访问业务页，登录后返回原路径并保留查询参数。验证同 UID 缓存迁移、不同 UID 与过期会话清理 |
| 5. 平台依赖 | 项目行使用 `ProjectRow`。App 的选择器、分组输入、附件与升级弹窗使用原生可编译实现，桌面保留筛选和拖拽 | 打开桌面筛选，选择负责人和最低优先级再重置。分别编译 Android、iOS 和微信小程序，App 验证字节码模式 |

迁一个已有页面时，先记录入口参数、请求、成功和失败行为，再将 `.vue` 改为 `.uvue` 和 `<script setup>`。用 `ref`、`reactive` 和 `computed` 接管 `data`、`this` 和计算属性。页面的 `onShow/onHide` 对应 `onPageShow/onPageHide`，模板 ref 调用的组件方法通过 `defineExpose` 明确暴露。布局用带显式主轴的 flex，文字样式直接落在 `text` 或控件上，组件内部用独立类承接样式。提交前核对 PC、窄屏和原生端各自的滚动、表单与返回行为。

## 旧登录页定制

旧前端定制可在项目提交 `0972a9c` 中查阅，对照官方 `uni-id-pages@1.1.27` 和项目全局样式 `App.uvue`、`common/global.scss`、`uni.scss`。

| 原来的行为 | x 版位置 |
| --- | --- |
| 窄屏背景由 `#f4f7f4` 渐变到 `#eef3ef`，内容顶部留出安全区加 32px，两侧为 36rpx。690px 起使用 450px 居中卡片和 60px Logo | `uni_modules/uni-id-pages-x/pages/auth-form.scss`、`components/uni-id-pages-x-auth-layout/` |
| 白色输入框高 48px、圆角 12px、边框 `#d9e4db`，字号 15px、行间距 14px。聚焦时边框为 `#42b983`，外圈宽 4px | `uni_modules/uni-id-pages-x/components/uni-id-pages-x-input/`，包裹输入框的表单允许焦点阴影绘制到边界外 |
| 普通、邮箱和管理员注册页的移动端顶部外边距为 0，渐变可见。提交按钮、禁用态、链接和协议勾选延续 Vue 绿色系 | `uni_modules/uni-id-pages-x/components/uni-id-pages-x-register-form/`、`components/uni-id-pages-x-agreements/`、`common/common.scss` |
| 邮箱注册、邮箱找回、管理员注册、输入回车、协议确认和按原密码修改密码 | `uni_modules/uni-id-pages-x/pages/register/`、`pages/retrieve/`、`pages/auth-form.js` 和项目的 `pages/ucenter/change-password.uvue` |

当前注册页面使用 x 版登录回调、头像和昵称组件。旧插件的页面、组件、前端脚本和静态资源已清理。`uni_modules/uni-id-pages` 提供现用的 `uni-id-co`、数据库 schema 和索引。升级 `uni-id-pages-x` 时比对前端定制，升级 `uni-id-co` 时保留项目的会话校验和账号注销定制。

## 验收记录

| 目标 | 已执行的验证 | 结果 |
| --- | --- | --- |
| PC / 窄屏 Web | Chrome 在 390、689、690、691、1440px 检查表单几何尺寸、颜色和焦点环像素。登录、注册、找回、协议、退出、旧会话处理以及项目与任务交互使用隔离数据 | 98/98 通过，31 个页面模块和桌面顶栏加载通过，本地发行构建通过 |
| Android App | HBuilderX 对主工程的 32 个页面执行 Vapor `bytecode` 编译，包括 12 个认证页面和 App 升级弹窗 | 编译通过。业务页面仍有原生样式兼容提示，真机交互待验 |
| iOS App | 隔离基座与主工程均完成字节码编译。iPhone 18 Pro 模拟器（iOS 27.2）从默认入口进入登录，用 XCTest 点击注册并返回。注册页验证码使用本地响应 | 编译与首屏、注册往返通过 |
| 微信小程序 | HBuilderX 随附编译器本地构建 `mp-weixin`，逐路由核对 `.js`、`.json`、`.wxml` | 31 个路由产物齐全，真机登录待验 |
| 自动化单测 | `npm run test:unit` 覆盖任务云对象和微信网页授权回调 | 10/10 通过 |

## 上线前联调

使用实际账号验收验证码送达、第三方授权、头像和附件上传。`uni_modules/uni-id-pages-x/config.uts` 中的协议地址沿用旧工程的占位值，上线前需填写本产品的有效协议。Web 发行还需当前 DCloud 账号获得本项目 AppID 的成员权限。

微信网页授权沿用公众号和网站应用两种入口。在 x 配置的 `appid.weixin.h5`、`appid.weixin.web` 填写各自的公开 AppID，并在微信侧登记回调域名。现有 `uni-id-co.loginByWeixin` 负责授权码交换。Android 和 iOS 的运营商一键登录通过 `uni.getUniVerifyManager()` 接入 `loginByUniverify`，实机联调需要已开通服务的 AppID、包含 `uni-verify` 模块的基座和运营商网络。鸿蒙已有华为账号入口，旧版专用的华为手机号授权弹窗仍需单独完成蒸汽适配和真机验收。
