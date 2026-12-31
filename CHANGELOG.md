# 变更与升级记录（CHANGELOG）

本文档归档各轮功能更新与云函数升级部署注意事项。最新部署说明见 [README.md](README.md)，工程规范见 [AGENTS.md](AGENTS.md)。

## 近期更新记录

### 夜间睡眠评级规则调整、代码模块化与清理
- 夜间睡眠自动评级规则放宽为：总夜醒 `0–1` 次为「优」，总夜醒 `2–3` 次且前后半夜均 `≤ 2` 次为「良」，总夜醒 `≥ 4` 次或任一半夜 `≥ 3` 次为「差」；历史自动评级记录按新口径展示，手动评级保留用户选择。需部署 `sleepRecord` 并重新编译前端。
- 按职责拆分 `pages/sleep/`、`pages/add/`、`pages/stats/` 大文件，引入 `utils/mergePageModules.js` 防重名冲突并统一 `createXxxMethods(deps)` 注入规范。
- 下线未使用的哭声提醒模块（清理 `cryAlertSubscription`、`cryAlertWebhook` 及首页订阅入口），清理历史停用维护云函数（`initFamily`、`fixDates`、`fixFamilyCode`、`checkData`、`cleanBadRecords`）。

### 夜间睡眠分半夜夜醒与睡眠日历
- 夜间睡眠支持记录前半夜/后半夜夜醒次数并自动匹配优/良/差；统计页新增睡眠日历红黄绿点位视图，入睡日自动对齐同日喂养与发热记录。需部署 `sleepRecord`、`getStats` 并重新编译前端。

### 家庭记录并发与一致性修复
- 先部署 `dailyCare`、`homeSummary`、`addRecord`、`updateRecord`、`getStats` 和 `sleepRecord`，再更新小程序。无需迁移历史记录；请让家人都使用新版，旧客户端仍可能提交整条旧记录。
- 调理剂量只从真实历史带出，缺少历史时留空；首页同项目当日首次打卡防重，需要新增另一次时用「再记」。快捷录入失败直接重试沿用原时间和请求编号，修改输入后按新记录处理。
- 编辑喂养记录时，其他人改过同一字段会提示重新核对，未改动的项目保留家人最新内容。统计按日期、时间和记录 ID 分页。

### 日常调理用药与排便对照
- 新增云函数 `dailyCare` 并更新 `homeSummary`；首次登记自动按需创建 `daily_care_records` 集合（建议权限设为「仅管理端可读写」）。
- 首页底部新增「日常调理」入口，吃药期间可在页内开启「首页每日打卡提醒」（存在 `families.dailyCarePlan` 全家同步），停药后随时关闭；页内自动按日对照调理记录与大便情况，支持复诊摘要复制，并同步纳入儿保综合摘要与离线备份导出。

### 首页回顾联动夜间睡眠轻量化
- 先部署更新后的 `sleepRecord`，再更新小程序。首页「昨日记录审查」通过 `createNightRating` 只补未填的评级，两人同时提交保留先保存的评级和备注。
- 白天小睡保留一键计时与时长补录，夜间睡眠改为「优 / 良 / 差」一键评级与可选备注（归属醒来当天），兼容保留旧的夜间时长记录，并同步进入儿保综合摘要与离线备份导出。

### 儿保综合摘要、头围曲线与离线备份
- 部署更新后的 `growthRecord` 与 `milestoneRecord`。生长记录新增可选头围（cm）与 WHO 0–5 岁头围曲线、修复动态体重纵轴溢出提示、新增「去儿保综合摘要」一键复制；发育里程碑扩展至 6/9/12/15/18/24 个月；仓库新增离线数据备份导出脚本 `scripts/exportBackup.js`。

### 发热用药与睡眠追踪上线
- 部署新增云函数 `healthRecord`、`sleepRecord` 以及更新后的 `homeSummary`。首次写入自动按需创建 `health_records` 与 `sleep_records` 集合（建议权限设为「仅管理端可读写」）。首页底部新增「发热用药」「睡眠小睡」入口，近 24 小时有发热或用药时首页顶部自动展示提醒横幅。

### 日常体验与菜单采购清单
- 部署 `addRecord`、`updateRecord`、`batchFeeding`、`homeSummary`（含更新后的 `validation.js`）。喂养记录新增通用备注 `note`；首页支持左右翻日、昨日审查直达与 7 天内疫苗轻提醒；辅食录入支持当日计划菜单一键填入；周菜单新增「采购清单」；统计页补充日均饮水与日均辅食。

### 疫苗重算、云端照片清理与饮水统计
- 部署 `batchVaccine`、`batchFeeding`、`getStats`、`deleteRecord`、`updateRecord`（后两个目录需包含 `photoCleanup.js`）。修改宝宝生日时疫苗页改为仅重算未接种且非手动调整的预计日期；删除或编辑去掉的照片改由云函数服务端清理。
- 启用饮水记录需先部署 `addRecord`、`updateRecord`、`batchFeeding`（含 `milkValidation.js`）和 `getStats`。用 `waterMl` 记录白水毫升数，`total` 仍只计算奶量。

### 数据一致性、照片短期链接与首屏加载优化
- 部署 `addRecord`、`updateRecord`、`batchFeeding`、`batchVaccine`、`foodTrial`、`weeklyMenu`、`homeSummary`、`supplement`、`getRecords`（含 `photoUrls.js`）、`getStats`。
- 照片保留原始 fileID，展示时由 `getRecords` 为 `feeding-photos/` 生成短期 HTTPS 链接；菜单草稿与页面快照按家庭与周隔离。
- 所有云函数统一锁定 `wx-server-sdk@4.0.2` 与 `sax@1.8.1`（同时写在 `dependencies` 与 `overrides`），避免 `Nodejs16.13` 云端安装误装 `sax@2.0.0` 导致冷启动失败（`145 code exit unexpected`）。
