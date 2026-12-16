# TeX 写作接口

[南大 TeX 控制台](https://tex.nju.edu.cn/console)使用 TeXPage。登录阶段复用浏览器会话，全部项目查询、正文写入、文件上传和云端编译均走纯 HTTP 与 WebSocket 协议接口。

JSON 响应为 `{status: {code}, result}`：`1` 成功、`1003` 登录失效、`1010` 二次验证。以下路径相对 `https://tex.nju.edu.cn`，来自官方前端及实网核对。

## 项目与文件

| 动作 | 请求 | 契约 |
| --- | --- | --- |
| 用户信息 | `GET /api/user/info` | 返回 `userKey`，用于上传目录与项目归属标识 |
| 模板目录 | `GET /zh/template?page=...` | HTML 中 `a[href^="/zh/template/"] h2` 提供标识和名称，下一页按 href 判断 |
| 项目列表 | `GET /api/project` | query：`page/projectName/sortBy=updateAt/getType=all`；结果：`list/pinnedList/hasMore` |
| 空白创建 | `POST /api/project` | JSON `{projectName}`，返回 `projectKey` |
| 模板创建 | `POST /api/project/byTemplate` | JSON `{key, isGuide:false}`，返回 `projectKey/versionNo` |
| 重命名 | `PUT /api/project/rename` | JSON `{projectKey, projectName}` |
| 文件列表 | `GET /api/project/files` | query：`projectKey/versionNo`；`result` 为数组，字段 `fileKey/filePath/fileName/parentKey/isDir/fileType/userKey` |
| 文件原文 | `GET /api/project/file` | query：`projectKey/versionNo/fileKey`；重定向至 `latex-file.texpageusercontent.com`，返回原始字节 |
| 源码 ZIP | `GET /api/project/download` | query：`projectKey/versionNo`；返回 ZIP |

编辑地址为 `/project/user/<projectKey>/<versionNo>`。正文按 UTF-8 解码，签名下载地址保留在请求内部。

## 文本保存与上传

`upload` 与 `write` 共用三步纯 HTTP 上传契约，全程在后台协议层完成：

1. 请求 `GET /api/user/uploadToken?folder=<userKey>&key=<userKey>/<uuid>` 获取上传凭据（支持预签名 `url` 或对象存储 STS 凭据 `accessKeyId/accessKeySecret/stsToken/region/bucket/endpoint/uploadDomain/forcePathStyle`）。
2. 通过 HTTP `PUT` 将字节流上传至目标对象存储（STS 凭据采用标准 AWS S3 SigV4 签名，签名 `host` 为虚拟主机或路径风格桶域名，传输至 `uploadDomain`）。
3. 请求 `POST /api/project/file` 完成项目登记，关键字段为 `addType:"upload"`、`ownerKey/projectKey/versionNo/isDir/parentKey/fileName/key/overwrite`。

`upload` 上传根目录单个非隐藏文件，体积小于 50 MiB，根目录 `parentKey="0"`，存在同名普通文件时设 `overwrite:true`（同名目录直接拒绝），登记完成后下载文件逐字节核对。

`write` 面向项目中已有的 `text/plain` 文件，沿用该文件的 `parentKey` 与 `fileName` 以 `overwrite:true` 覆盖 UTF-8 正文，写入完成后立即回读服务器正文核对一致。

## 编译与日志

云端编译直连 `wss://socket.tex.nju.edu.cn/socket.io/?EIO=4&transport=websocket`（携带 `.tex.nju.edu.cn` 会话 Cookie 与 `Origin: https://tex.nju.edu.cn`）：

1. 完成 Engine.IO v4 与 Socket.IO 握手（`0{}` -> `40` -> `40{}`），按需回复心跳包（`2` -> `3`）。
2. 发送 `request` 事件 `action:"post:/api/project/joinRoom"` 加入项目房间。
3. 发送 `request` 事件 `action:"get:/api/project/compile"`（携带 `ownerKey/projectKey/versionNo/filePath/fileKey/line/column/mainFile`），按 `requestId` 等待本次任务的 `response`，校验 `isCurrentTaskResult` 并解析结果。

| 读取 | 契约 |
| --- | --- |
| 最近结果 | `GET /api/project/compileResult/pdf?projectKey=...&versionNo=...`；含 `pdfUrl/pdfSize/logUrl/blgUrl` |
| PDF | `GET /api/project/pdf/download?projectKey=...&versionNo=...` |
| 日志 | 读取结果的 `logUrl`，返回文本 |

下载 PDF 前检查本次编译日志：错误匹配 `!` 或文件名加行号，排除 `ignored error`，拦截 `No pages of output.`；通过后下载并校验 `%PDF-` 文件头。

## 验证范围

空白/模板创建、重命名、纯 HTTP 新建上传与同名覆盖替换、纯 HTTP 正文写入回读、纯 WebSocket 云端编译、源码下载、PDF/日志读取以及失败编译拦截均已实网验证。
