# 开发与协作规范（AGENTS.md）

本文件沉淀 `yalerong/baby-feeding` 的工程红线与目录约定，供开发者和 AI 编程助手在改动代码时统一遵循，避免项目长期演进成难以维护的“屎山”。

## 1. 架构原则（零构建、轻量优先）

- **保持根目录零第三方 npm 依赖**：不引入 TypeScript、Webpack、Taro 等重型构建链，确保 `npm test` 开箱即跑、微信开发者工具直接编译。
- **所有云端写入只走云函数**：小程序前端不得直接对云数据库集合执行 `add` / `update` / `remove` / `set`（由 `tests/clientDbWrites.test.js` 守门）。
- **家庭隔离统一按 `familyCode`**：所有云函数读写必须校验非空 `familyCode`，按 `familyCode` 隔离数据与本地缓存（`utils/pageSnapshot.js`、`utils/menuStorage.js`）。
- **日期统一按北京时间（UTC+8）计算**：禁止直接用 `new Date().toISOString().slice(0, 10)` 作为自然日；前端统一用 `utils/date.js`，云函数显式按 `UTC+8` 偏移计算。

## 2. 模块拆分与代码规模红线

- **单文件行数上限（CI 守门）**：
  - `pages/**/*.js` 不超过 **680 行**；
  - `cloudfunctions/**/*.js` 不超过 **650 行**。
- **大页面拆分统一采用工厂注入模式**：
  - 拆分出的页面子模块必须导出 `createXxxMethods(deps)` 工厂函数，由入口页通过 `utils/mergePageModules.js` 合并到 `Page(...)`；
  - 子模块顶部不得直接 `require` 有状态或测试会重建/拦截的工具（如 `pageSnapshot`、`dateUtil`、`sleepLog`、`chartCanvas`），必须通过 `deps` 注入，保证单测刷新模块缓存时无状态残留；
  - 新增拆分模块时，同步把互斥校验加进 `tests/repoContracts.test.js`。
- **禁止复制粘贴后各自漂移**：
  - 跨云函数或前后端共用的核心逻辑统一放在 `shared/` 单一真源目录（如 `milkValidation.js`、`validation.js`、`photoCleanup.js`、`fetchAll.js`、`reviewId.js`、`sleepRatingRule.js`），并在 `scripts/syncShared.js` 中声明目标路径；
  - 修改真源后运行 `npm run sync-shared` 同步各副本，`npm test` 会通过 `checkShared()` 强制校验所有副本与真源字节完全一致。
- **新功能公共封装**：
  - 新增页面或云函数调用优先复用 `utils/cloudCall.js`（统一 `familyCode` 透传、拆包 `result.success` 与错误对象）；
  - 新增单元测试优先复用 `tests/helpers/wxMock.js`（统一 `wx` / `Page` / `Component` 模拟），减少测试样板。

## 3. 微信云函数部署与依赖锁

- 运行环境固定为 **`Nodejs16.13`（内置 npm 8.1.2，不支持 `overrides`）**。
- 每个 `cloudfunctions/<name>/package.json` 必须同时锁定：
  - `"dependencies": { "wx-server-sdk": "4.0.2", "sax": "1.8.1" }`
  - `"overrides": { "sax": "1.8.1" }`
  避免云端安装依赖误装 `sax@2.0.0` 导致冷启动 `145 code exit unexpected`（由 `tests/repoContracts.test.js` 强制校验）。
- 首次部署或修改依赖后必须选择「云端安装依赖」；修改任何 `cloudfunctions/<name>/` 代码后，**推送 GitHub 不会自动部署云函数**，需手动/通过 CloudBase 部署对应云函数并核验状态为 `Active`。
- 禁止在 `cloudfunctions/` 下保留已停用的维护脚本空壳；一次性离线维护或数据导出脚本统一放在 `scripts/`（不直连云端写入）。

## 4. 关键业务口径约定

- **夜间睡眠日期归属**：`sleep_records` 中 `type === 'night_rating'` 的 `startDate` 存**醒来当天（早起打卡日）**；日历视图、儿保 `poorNotes` 和备份导出展示时统一减 1 天显示为「昨晚（入睡日）」，与同日喝奶/发热记录对齐。
- **统计页轻量化**：`pages/stats/stats.js` 365 天首屏 `setData` 体积受单测约束（`< 16KB`），不得把完整明细塞进页面 `data`。
- **样式复用**：新增页面/卡片优先使用 `app.wxss` 的 CSS 变量与公共类，避免在页面 `.wxss` 中大段复制通用色值、圆角和弹窗样式。

## 5. 本地隐私与安全红线

- **严禁提交、暂存或回滚本地私有配置**：`project.config.json`（含本地 AppID）、`config.local.js`（含云环境 ID 与家庭码）、`project.private.config.json`。
- 冒烟测试云函数时，严禁写入或修改生产家庭 `FAMILY` 的真实记录，必须使用独立临时 `familyCode` 并在测完后清理。

## 6. 每次改动必跑校验

```bash
npm test
npm run check-shared   # 修改 shared/ 后用 npm run sync-shared 同步副本
```

`npm test` 会运行全部回归测试及 `tests/repoContracts.test.js` 全仓守门（WXML 事件绑定、路由、云函数引用、依赖锁、语法、文件行数上限、共享副本一致性、孤儿目录检查）。修改记录统一追加到 `CHANGELOG.md`，保持 `README.md` 简洁。
