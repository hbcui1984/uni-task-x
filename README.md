# uni-task-x

基于 uni-app x 和 uniCloud 的团队任务管理系统。App 使用蒸汽字节码，桌面 Web 保留项目导航、筛选和任务拖拽。升级步骤、Vue 绿登录页定制和各端验收结果见[迁移记录](docs/uni-app-x-migration.md)。

## 功能特性

### 项目管理
- 创建、编辑、归档项目
- 项目成员管理（管理员/普通成员）
- 邀请码快速加入项目

### 任务管理
- 任务增删改查，支持富文本描述
- 任务状态流转（待处理/进行中/已完成/已归档）
- 优先级设置（高/中/低）
- 截止日期与逾期提醒
- 任务分组与拖拽排序
- 子任务支持
- 附件上传与管理

### 团队协作
- 任务分配与负责人管理
- 操作日志自动记录
- 项目动态实时展示
- 「我的任务」个人视图

## 界面预览

### PC端

项目列表：

<img width="2706" height="1106" alt="image" src="https://github.com/user-attachments/assets/f08c41c9-1aff-49db-8a3d-75a1f7d39415" />

任务列表：

<img width="2826" height="1606" alt="image" src="https://github.com/user-attachments/assets/8b546a05-f4f9-4449-8693-fdde7037b4d7" />

支持子任务和评论：

<img width="1812" height="1100" alt="image" src="https://github.com/user-attachments/assets/58cbfb35-6990-4b25-a595-632b19813f5b" />

任务动态自动记录：

<img width="1798" height="1022" alt="image" src="https://github.com/user-attachments/assets/a22ca641-f59f-423b-b927-af0231b1f182" />

快捷查看“我的任务“：

<img width="2848" height="984" alt="image" src="https://github.com/user-attachments/assets/a6ec0f6a-6250-421a-a56d-3f7a85a3b4ab" />


### 微信小程序

<img width="1732" height="1060" alt="uni-task-weixin" src="https://github.com/user-attachments/assets/fe588d75-aa18-4769-8974-6c6682007429" />

## 技术栈

| 类别 | 技术 |
|------|------|
| 前端框架 | uni-app x、Vue 3 组合式 API |
| 状态管理 | Vuex |
| UI 组件库 | uni-ui |
| 后端服务 | uniCloud |
| 用户认证 | uni-id-pages-x、uni-id-co |

## 支持平台

- H5
- 微信小程序
- iOS App
- Android App
- HarmonyOS 的运行验收待完成

## 项目结构

```
uni-task-x/
├── components/              # 自定义组件
│   ├── TaskList/           # 任务列表组件（支持拖拽）
│   └── TaskDetail/         # 任务详情组件集
├── pages/
│   ├── opendb-projects/    # 项目管理
│   ├── opendb-task/        # 任务管理
│   ├── task-logs/          # 项目动态
│   └── ucenter/            # 用户中心
├── store/                   # Vuex 状态管理
│   └── modules/            # 模块：task/user/app/error
├── utils/                   # 工具函数
├── common/                  # 公共样式与主题配置
├── uniCloud-alipay/        # 云开发
│   └── cloudfunctions/     # 云函数/云对象
│       ├── task-co/        # 任务云对象
│       ├── project-co/     # 项目云对象
│       └── task-logs-co/   # 日志云对象
└── uni_modules/            # uni-app 插件
```

## 快速开始

### 环境准备

1. 安装 [HBuilderX](https://www.dcloud.io/hbuilderx.html)（推荐）
2. 注册 [DCloud 开发者账号](https://dev.dcloud.net.cn/)
3. 开通 uniCloud 服务

### 安装与运行

```bash
# 克隆项目
git clone https://github.com/hbcui1984/uni-task-x.git

# 进入项目目录
cd uni-task-x

# 安装依赖
npm install
```

### 云服务配置

1. 使用 HBuilderX 打开项目
2. 在 `uniCloud-alipay` 目录检查支付宝云服务空间关联。开发使用 uniCloud 本地调试。

### 运行项目

在 HBuilderX 的「运行」菜单选择浏览器、微信开发者工具、模拟器或真机。桌面 Web 优先使用 Chrome。

`npm run test:unit` 先运行项目的 Vitest 用例，再通过 HBuilderX 官方 uniCloud 测试运行器执行支付宝云对象和 JQL 规则用例。完整检查需要带 uniCloud 测试功能的 HBuilderX 5.34 或更高版本。如 CLI 未被自动找到，用 `HBUILDERX_CLI_PATH` 指定其路径。两组检查都通过才算成功。

无 HBuilderX 的环境可以执行 `npm run test:unit:node`，结果只代表 Node 用例。云端离线检查可单独执行 `npm run test:unit:cloud`。

## 数据库设计

| 数据表 | 说明 |
|--------|------|
| opendb-projects | 项目信息 |
| opendb-task | 任务数据 |
| task-group | 任务分组 |
| opendb-task-logs | 操作日志 |

## 主题配置

在「设置 → 外观主题」切换 Vue 绿和晴空蓝。应用会记住上次选择。

颜色定义集中在 [common/color-tokens.js](common/color-tokens.js)。修改色板后运行 `npm run theme:sync`，同步编译用的 Sass 默认值。

样式按用途取色，例如 `var(--color-text-secondary)`、`var(--color-bg-card)` 和 `var(--color-danger)`。图标和原生控件需要实际色值时引用 `uiColors.textSecondary` 等常量。随皮肤变化的颜色通过 [common/theme.js](common/theme.js) 的 `themeColors` 和 `themeStyle` 获取。

`pages.json` 提供原生底栏初始配置。新增色板时，在 `static/tabbar` 下加入对应的选中图标，例如 `me_active_blue.png`。

## 开发计划

- [ ] 消息通知推送
- [ ] 看板视图（Kanban）
- [ ] 数据统计面板

## 贡献指南

欢迎提交 Issue 和 Pull Request！

1. Fork 本仓库
2. 创建功能分支 (`git checkout -b feature/AmazingFeature`)
3. 提交更改 (`git commit -m 'Add some AmazingFeature'`)
4. 推送到分支 (`git push origin feature/AmazingFeature`)
5. 创建 Pull Request

## 开源协议

[MIT License](LICENSE)

## 相关链接

- [uni-app 官方文档](https://uniapp.dcloud.net.cn/)
- [uniCloud 官方文档](https://uniapp.dcloud.net.cn/uniCloud/)
- [uni-id 文档](https://uniapp.dcloud.net.cn/uniCloud/uni-id.html)
