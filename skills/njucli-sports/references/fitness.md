# 体测成绩接口

官方入口：[我的体测成绩](https://ggtypt.nju.edu.cn/pft/myresult)。CLI 使用 `njucli sports fitness-results --format json`，MCP 使用 `sports_fitness_results`。

## 请求流程

所有请求复用当前账号的公共 SSO 会话，站点为 `https://ggtypt.nju.edu.cn`。

| 请求 | 作用 |
| --- | --- |
| GET `/ggtypt/home` | 建立公共体育平台会话。 |
| GET `/pft/loginto` | 取得页面中 `window.location.href` 指向的体测登录地址。 |
| GET `/pft/loginto?ret=…` | 使用当次返回的 `ret` 建立体测子系统会话。 |
| GET `/pft/myresult` | 读取 `#dataTables-main` 的表头和全部成绩行。 |

返回值的 `url` 为官网成绩页，`items` 将每个学年的表头与对应单元格逐项映射。成绩值保留官网原文，包括单项成绩、得分、等级、加分、空字符串与总分“暂无”。

## 接口实测

2026-12-05 使用本人授权账号的有效 SSO，通过真实 HTTP 请求完成上述四步。首次进入体育站点时仅携带公共 SSO 会话，四个请求均返回 HTTP 200；子系统登录最终到达 `/pft/home`，成绩请求最终到达 `/pft/myresult`。

实际成绩表包含 19 列、3 条学年记录，与已登录官网页面一致。以下为请求日志中保留的结构与结果字段：

```json
{
  "homeStatus": 200,
  "loginStatus": 200,
  "handoffStatus": 200,
  "handoffPath": "/pft/home",
  "resultStatus": 200,
  "resultPath": "/pft/myresult",
  "headers": 19,
  "periods": [
    { "period": "2026-2027学年", "totalScore": "暂无", "cells": 19 },
    { "period": "2025-2026学年", "totalScore": "暂无", "cells": 19 },
    { "period": "2024-2025学年", "totalScore": "暂无", "cells": 19 }
  ]
}
```
