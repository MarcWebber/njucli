# TeX 纯协议上传、写入与云端编译验证报告

本报告记录 `fix/tex-http-protocol` 分支的全仓协议巡检结论、`njucli-tex` 纯 HTTP 与 WebSocket 协议改造后的本地工程检查及实网脱敏验证证据。

## 1. 实网业务验收（零浏览器 UI 启动）

| 能力项 | 执行入口与脱敏参数 | 实际结果与回读核对 |
| --- | --- | --- |
| 新建文件上传 | `njucli tex upload <PROJECT_KEY> <LOCAL_FILE> --version <VERSION_NO> --format json` | 返回 `ok: true`；经 `GET /api/user/uploadToken` + S3 SigV4 `PUT` + `POST /api/project/file`（`overwrite: false`）完成登记，随后逐字节回读一致 |
| 同名文件覆盖上传 | 对已存在文件再次执行 `njucli tex upload <PROJECT_KEY> <LOCAL_FILE> --version <VERSION_NO> --format json` | 返回 `ok: true`；登记携带 `overwrite: true`，原 `fileKey` 保持稳定，连续上传并回读校验 60 个真实论文文件（含 `.tex`、`.cls`、`.def`、`.bib`、矢量 `.pdf` 与 `.png`，单文件最大 1.36 MB）全部一致 |
| 正文覆盖写入 | `njucli tex write <PROJECT_KEY> main.tex --version <VERSION_NO> --input ./main.tex --format json` | 返回 `{"ok":true,"data":{"path":"main.tex","bytes":13415}}`；复用纯 HTTP 上传并携带 `parentKey` 与 `overwrite: true`，写后通过 `client.read` 回读 UTF-8 正文完全一致 |
| 云端编译与 PDF 导出 | `njucli tex compile <PROJECT_KEY> main.tex --version <VERSION_NO> --output ./compiled.pdf --format json` | 返回 `{"ok":true,"data":{"path":".../compiled.pdf","bytes":11889799}}`；经 `wss://socket.tex.nju.edu.cn/socket.io/?EIO=4&transport=websocket` 完成 Engine.IO v4 握手、`joinRoom` 与 `compile`，按 `requestId` 匹配结果并校验编译日志，导出 84 页 PDF 文件且中文字形提取完整 |

### 脱敏命令日志摘录

```text
[1/60] OK: N01_biz_tables.png (1358529 bytes)
[17/60] OK: ch01.tex (11782 bytes)
[52/60] OK: main.tex (13415 bytes)
[60/60] OK: references.bib (14004 bytes)
{"ok":true,"data":{"path":"main.tex","bytes":13415}}
{"ok":true,"data":{"path":"<OUTPUT_DIR>/texpage_compiled.pdf","bytes":11889799}}
```

## 2. 工程构建、测试与打包检查

- **类型检查与构建**：`pnpm lint`（TypeScript strict）与 `pnpm build` 全部通过。
- **自动测试套件（`pnpm test`，7 项测试全部通过）**：
  - `tests/account-lock.test.mjs`：多进程账号锁互斥与安全释放通过。
  - `tests/cli-install.test.mjs`：全局安装打包产物、22 个独立 Skill 与 38 个聚合 MCP 工具（覆盖 329 项操作）全部验证通过。
  - `tests/invariants.test.mjs`：凭据脱敏、认证层依赖 DAG、日期代数、账号隔离与高危操作门禁全部验证通过。
- **打包清单检查**：`npm pack --dry-run` 正常生成 `njucli-0.1.0.tgz`（227 个文件，1.5 MB），源码、文档与产物均已脱敏。
