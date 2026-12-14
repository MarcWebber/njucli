# 评教/荣誉称号/就业查询、核心写接口、架构精简与 MCP 聚合验证报告

本报告记录 `feat/eval-honor-job-and-refactor` 分支的功能验收、架构重构基线对照、属性测试与实网脱敏验证证据。

## 1. 新增能力与写接口线上验收

| 能力域 | 执行命令与脱敏参数 | 验证结果与回读核对 |
| --- | --- | --- |
| 网上评教 | `njucli ehall eval list --format json`、`eval history --page 1 --size 2 --format json` | `ok: true`，返回历史提交记录与总条数；开放问卷保存与提交支持 `--dry-run` 预览及 `--yes` / `confirmed=true` 门禁 |
| 荣誉称号全流程 | `ehall honor list`、`honor form <HONOR_ID>`、`honor applications`、`honor application <APPLICATION_ID>`、`honor save --input draft.json --dry-run`、`honor submit/withdraw/delete <APPLICATION_ID>`（预览） | 全部返回 `ok: true`；`save --dry-run` 通过官方 `checkSubmitApply.do` 资格校验与默认值读取；提交、撤回与删除预览准确判定 `canSubmit` / `canWithdraw` / `canDelete` 状态 |
| 奖学金撤回与删除 | `ehall scholarship withdraw <APPLICATION_ID>`、`ehall scholarship delete <APPLICATION_ID>`（预览） | `ok: true`，调用 `getScholarShipInfo.do` 核对 `hasback` 与草稿状态 `SHZT=0` 并返回 `reviewUrl` |
| 个人资料更新 | `ehall profile awards`、`ehall profile-update awards <RECORD_ID> --input upd.json --dry-run` | 正确识别学校系统同步记录并返回 `USER_ACTION_REQUIRED` 保护提示 |
| 假期行程撤回 | `ehall trip`、`ehall trip-withdraw` | 当期关闭或暂无已提交记录时按约定返回 `USER_ACTION_REQUIRED` 状态提示 |
| 就业信息查询 | `njucli job positions 软件 --size 2 --format json` | `ok: true`，返回在招岗位分页与企业招聘简章编号 |
| 协同表格全链路写入、上传与删除 | 在个人工作区临时表依次运行 `table create` -> `sheet-add` -> `column-add` -> `upload` -> 携带上传 `cellValue` 执行 `append` -> `row-delete --yes` -> `view-delete --yes` -> `column-delete --yes` -> `sheet-delete --yes` | 全链路 9 步全部成功并通过写后回读校验；测试结束后删除临时测试表，`table bases` 确认剩余临时表数为 `0` |

## 2. 架构精简与性能优化验证

| 优化指标 | 优化前基线 | 优化后结果 | 变化幅度 |
| --- | --- | --- | --- |
| 核心 TypeScript 源文件数（`src/` + `skills/`） | 153 个 | 85 个 | -44.4%（认证层实现与业务驱动完全解耦） |
| 核心 TypeScript 代码量（重构二阶段收敛） | 15,535 行 | 10,542 行 | -32.14%（保持全部业务能力与外部契约） |
| `njucli --help` 冷启动中位耗时 | 358.1 ms | 167.2 ms | -53.3%（`@modelcontextprotocol/sdk`、`playwright-core`、邮件库均按需加载） |
| CLI / MCP 契约差分核对 | 309 个 CLI 叶子命令 / 310 个 MCP 动作 | 100% 一致 | 新增写接口前逐项比对全部匹配，合入后覆盖全部 22 个 Skill、329 项动作 |

## 3. MCP 按域读写分层聚合验证

| 度量维度 | 聚合前平铺模式 | 聚合后分层模式 | 说明 |
| --- | --- | --- | --- |
| 暴露工具总数 | 324 个（本批合入后扩展至 329 项动作） | **38 个**（含 `njucli_help` + 21 个业务域 `_read`/`_write`） | 低于常见客户端 40 工具上限，覆盖全部 329 项操作 |
| 握手 JSON Schema 体积 | 250,038 B（约 71,439 Token） | **36,718 B**（约 10,491 Token） | 握手上下文体积下降 85.3% |
| 按域筛选启动 | 全量加载 | `njucli mcp --domains ehall,table` | 精准暴露 5 个工具（安装测试实测通过） |
| 实时 MCP 调度检查 | `njucli_help({})`、`njucli_help({ domain: "ehall", action: "honor_save" })`、`ehall_read({ action: "honor_list" })`、`ehall_write({ action: "honor_submit", ... })` 预览、`institution_read({ action: "list" })` | 全部 `ok: true` | 高危写入动作保留 `destructiveHint: true` 与 `confirmed: false` 默认门禁 |

## 4. 属性不变量与全量工程测试

- **工程构建与打包**：`pnpm lint`（TypeScript strict）、`pnpm build` 与 `npm pack --dry-run`（225 文件 / 1.5 MB）均以退出码 `0` 通过。
- **安装、并发与属性套件（`pnpm test`，7 项测试全部通过）**：
  - `tests/account-lock.test.mjs`：多进程账号锁互斥与安全释放。
  - `tests/cli-install.test.mjs`：全局安装打包产物、22 个 Skill、38 个聚合 MCP 工具（全量覆盖 329 项动作）、`market` 输入校验、`institution_read` 结果一致及 `--domains` 筛选验证。
  - `tests/invariants.test.mjs`：5 项确定性属性与不变量验证（220+ 样本凭据脱敏完备性与幂等性、认证层依赖 DAG 无环与历史键值兼容、500 样本日期代数双射、`0600` 权限与畸形 PID 锁恢复、全部高危 MCP 工具标注与确认门禁）。
