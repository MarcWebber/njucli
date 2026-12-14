# 就业信息接口

来源为[南京大学就业门户](https://job.nju.edu.cn/)，接口根路径为 `https://job.nju.edu.cn/api/career`，均使用 HTTP `GET` 请求并返回 JSON。

| 能力 | 路径 | 主要参数或结果 |
| --- | --- | --- |
| 招聘岗位 | `/job/positions` | `page/size/keywords/location/education/fullTime`；返回 `content/page` |
| 招聘简章列表 | `/job/recruitments` | `page/size/keywords`；返回 `content/page` |
| 招聘简章详情 | `/job/recruitments/{id}` | 返回企业介绍、网申联系方式与 `positions` |
| 宣讲会列表 | `/job/fair/specifics` | `page/size/keywords`；返回时间、校区、场地与容量 |
| 宣讲会详情 | `/job/fair/specifics/{id}` | 返回宣讲会详情与参会单位列表 |
| 双选会列表 | `/job/fair/mutual-selections` | `page/size/keywords`；返回双选会列表 |
| 通知公告列表 | `/content/informations` | `page/size/keywords`；返回公告列表及 `loginRequired` 标记 |
| 通知公告详情 | `/content/informations/{id}` | 返回公告正文 HTML；部分限校内公告返回 HTTP 401 |
| 就业日历 | `/calendar/events` | `year/month`；返回当月有活动日期 `dates` 与活动列表 `events` |

以上全部查询与详情接口已通过公开实网请求验证（限校内查看的基层公告详情按远端 `401` 提示原样报告）。
