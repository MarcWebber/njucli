# AI 客户端接入

NjuCLI 提供统一 CLI（328 条原子命令）、按域聚合的 stdio MCP 工具（38 个工具覆盖 329 项操作）与包含 22 个独立业务 Skill 的 NjuCLI Skills 套件。安装步骤见 [README](../README.md#一键安装)。

## 选择入口

| 宿主能力 | 使用方式 |
| --- | --- |
| 读取 Skill 并执行本机命令 | 按 Skill 完成查询、下载和用户指定的写入 |
| 支持本地 stdio MCP | 收发邮件、编辑文档与论文、管理文件和表格、选退课、评教、报修及查询 |
| 支持远程 HTTP 工具 | 需要宿主另行提供本地执行环境 |

仓库的 `.codex-plugin/plugin.json` 提供套件清单，`.mcp.json` 提供 MCP 配置。全局安装将整个套件注册到 `${CODEX_HOME:-~/.codex}/skills/njucli/`，22 个业务子目录保留自己的 `SKILL.md`，宿主按任务选择对应 Skill。其他支持递归发现的宿主可通过 `NJUCLI_SKILLS_DIR` 指定全局 Skills 目录，套件注册到其中的 `njucli/`。目录与验证范围见[安装与维护](installation.md)。

Claude Code 使用 `.claude-plugin/` 中的原生插件与 marketplace 声明，按 [Claude Code 安装步骤](installation.md#claude-code)一次安装全部业务 Skill 和 MCP 入口。

## MCP 配置

将以下服务合并到宿主配置：

```json
{
  "mcpServers": {
    "njucli": {
      "command": "njucli",
      "args": ["mcp"]
    }
  }
}
```

宿主需能在 PATH 找到 `njucli`，也可将 `command` 改为本机绝对路径。`mcp` 使用标准输入输出传输协议。同一账号的调用由共享认证串行处理，读取最新 Cookie 后执行。

## MCP 聚合工具与业务域

`njucli mcp` 按「21 个业务域 × 读写安全边界」聚合注册为 **38 个工具**（包含 `njucli_help`、21 个只读工具与 16 个写入工具，覆盖全部 329 项操作）：

- `njucli_help`（只读）：按 `domain` 与可选 `action` 按需检索完整 JSON Schema、必填字段与权限标注。
- `<domain>_read`（只读，`readOnlyHint: true`）：按 `{ action, params }` 分发本域全部只读查询。
- `<domain>_write`（写入，`readOnlyHint: false`）：按 `{ action, params }` 分发本域写操作，高危动作沿用预览与 `confirmed: true`（或 `yes: true`）门禁。

支持 `njucli mcp --domains ehall,box,table` 按需挂载指定业务域，进一步缩减握手期工具体积。新增 CLI 动作时，安装检查会通过 `njucli_help` 核对全量覆盖。

| 业务域（`domain`） | 覆盖范围 | MCP 工具与动作数 |
| --- | --- | --- |
| `auth` | 统一认证、账号隔离、后台保活、登录后自启动与升级 | `auth_read`（5）、`auth_write`（12） |
| `box` | 南大云盘文件、分享链接、SeaDoc 在线文档、图表与白板 | `box_read`（17）、`box_write`（28） |
| `campus` | 校园新闻通知、食堂信息、开源镜像与今日综合日程 | `campus_read`（6） |
| `dorm` | 宿舍电费房间绑定与充值记录 | `dorm_read`（5）、`dorm_write`（2） |
| `ehall` | 教务课表、成绩考试、选退课、评教、荣誉称号、奖学金、行程与个人资料 | `ehall_read`（34）、`ehall_write`（18） |
| `hospital` | 校医院预约、体检报告、乙肝结果与大学生医保 | `hospital_read`（11）、`hospital_write`（3） |
| `institution` | 院系机构目录、教师联系方式、后勤电话与资料导出 | `institution_read`（6）、`institution_write`（1） |
| `itxia` | IT 侠电脑维修预约、打开预约单、进度查询与取消 | `itxia_read`（3）、`itxia_write`（2） |
| `job` | 南大就业门户岗位、招聘简章、宣讲会、双选会、公告与日历 | `job_read`（9） |
| `library` | 图书馆书目馆藏、借阅续借、跨校区委托及研修间预约 | `library_read`（14）、`library_write`（9） |
| `lms` | 智汇南雍课程、课件、测试、文件、助教作业管理与学生提交 | `lms_read`（9）、`lms_write`（10） |
| `mail` | 南大校园邮箱绑定、多邮箱切换、检索阅读、附件下载与发送 | `mail_read`（6）、`mail_write`（5） |
| `market` | 南哪咸鱼板块浏览、关键词检索、作者筛选与帖子详情 | `market_read`（4） |
| `pay` | 校园卡余额与消费充值记录 | `pay_read`（2） |
| `se` | 软件学院教学支持系统课程、名单、作业、成绩与自助选课 | `se_read`（9）、`se_write`（2） |
| `self_service` | 自助证明与电子成绩单申请、申请管理与云打印 | `self_service_read`（8）、`self_service_write`（5） |
| `software` | 校园正版软件目录查询与安装包下载 | `software_read`（2）、`software_write`（1） |
| `sports` | 历年体测成绩、体育场馆时段、本人订单、财务详情与办理链接 | `sports_read`（9） |
| `table` | 南大协同表格模板、读写记录、文件上传、外部应用填报与结构维护 | `table_read`（8）、`table_write`（14） |
| `tex` | 南大 TeXPage 项目管理、文件读写、上传素材与在线编译 | `tex_read`（5）、`tex_write`（8） |
| `youth` | 青年平台志愿时长、活动报名评价、二课成绩单、实践与社团 | `youth_read`（31）、`youth_write`（6） |

## 客户端指南

- [Claude Code](installation.md#claude-code)：用户级插件安装、组件检查和更新。
- [WorkBuddy](workbuddy.md)：MCP 配置、Skills 安装与客户端发现检查。

## 任务使用

| 任务 | 工作流程 |
| --- | --- |
| [统一认证与账号](../skills/njucli-auth/SKILL.md) | 管理本地隔离账号与统一认证凭据，执行浏览器或无交互身份校验，按需启动后台保活守护进程及跨平台登录后自启动 |
| [学院与教师](../skills/njucli-institution/SKILL.md) | 1. 使用 `teachers` 或 `search --kind teacher` 按姓名、学院查询教师，匹配结果默认将已有电话或邮箱者排前，并在详情中将联系方式置于履历前。2. 当快照缺少个人联系方式时，使用 `teacher <id> --live` 实时核对个人主页及明确链接的官方主页。3. 当个人联系方式仍需补充时，使用 `show <id>` 查询所在机构办公电话与邮箱，并明确标注为单位联系方式。4. 缺项仅说明当前资料待核对或模板占位已过滤，保持客观表述 |
| [IT 侠维修](../skills/njucli-itxia/SKILL.md) | 根据用户维修需求提交预约，输出 `openScript` 与 `retrieveUrl` 打开预约单，按编号或姓名手机号查询状态、处理人与回复；取消须经用户确认后在 CLI 带 `--yes` 或通过 `itxia_write` 传 `yes: true` |
| [青年平台](../skills/njucli-youth/SKILL.md) | 查询志愿时长、活动、培训、社团、社会实践与第二课堂成绩单，导出成绩单 PDF，按用户指定办理活动或培训报名、取消及评价 |
| [就业信息](../skills/njucli-job/SKILL.md) | 公开查询招聘岗位、企业招聘简章、专场宣讲会、双选会、就业日历与校内通知 |
| [协同表格](../skills/njucli-table/SKILL.md) | 查找与复制官方模板，创建表格、工作表、字段、公式和视图，上传附件、按行 ID 批量读写数据、提交外部应用表单及按 `--yes` / `confirmed: true` 删除结构与记录 |
| [云盘](../skills/njucli-box/SKILL.md) | 查询资料库与目录，上传下载或管理文件；创建、读取并更新 SeaDoc 文档、图表与 Excalidraw 白板；生成分享与收集链接时将 `url` 交给用户并保留 `id` 供撤销 |
| [教务与办事大厅](../skills/njucli-ehall/SKILL.md) | 查询空闲教室、课表、成绩、考试与培养方案；办理研究生选退课、假期行程填报与撤回、个人资料新增更新与删除；支持网上评教、荣誉称号与奖学金的草稿保存、预览核对及用户确认后提交、撤回与删除 |
| [论文写作](../skills/njucli-tex/SKILL.md) | 列出与创建 TeX 项目，按用户材料读写正文、上传插图与参考文献，编译后读取日志并下载 PDF |
| [自助服务](../skills/njucli-self-service/SKILL.md) | 从实时目录申请电子成绩单或纸质证明，查询费用与取件码、管理申请、查找打印机，通过邮件领取电子文件并办理云打印上传与删除 |
| [邮箱](../skills/njucli-mail/SKILL.md) | 绑定与切换多个校园邮箱，检索与阅读邮件并保持原有已读状态，下载附件、发送邮件与回复线程 |
| [软件学院课程](../skills/njucli-se/SKILL.md) | 查询课程、课程目录、名单、作业附件、提交链接与成绩，办理自助选课 |
| [智汇南雍](../skills/njucli-lms/SKILL.md) | 查询课程、课件活动、作业、测试与待办，上传下载文件，办理本人作业提交与撤回，支持教师或助教创建、修改、发布与删除作业 |
| [图书馆藏书与借阅](../skills/njucli-library/SKILL.md) | 检索书目与实时馆藏分布，查询本人借阅与请求，办理图书续借、预约、跨校区委托及联系方式验证 |
| [图书馆研修间](../skills/njucli-library-room/SKILL.md) | 查询研修间房间、开放日期与可用时段，创建与取消本人预约（MCP 归属 `library` 域） |
| [校园信息](../skills/njucli-campus/SKILL.md) | 查询校园新闻、通知、食堂联系方式与 NJU Mirror 开源镜像；`campus today` 汇总当天课表、借阅与体育预约 |
| [南哪咸鱼](../skills/njucli-market/SKILL.md) | 直连公开板块浏览最新帖子，支持连续翻页、多关键词检索、按作者筛选与详情图片读取 |
| [体育与体测](../skills/njucli-sports/SKILL.md) | 查询历年体测成绩、体育场馆与时段、本人创建的预约及财务详情，返回官方预约与取消办理链接 |
| [校园卡](../skills/njucli-pay/SKILL.md) | 查询本人校园卡余额及消费、充值账单记录 |
| [宿舍服务](../skills/njucli-dorm/SKILL.md) | 查询与维护宿舍电费房间绑定，查询电费充值记录 |
| [校医院与医保](../skills/njucli-hospital/SKILL.md) | 查询预约项目、校区、日期与时段，创建与取消本人预约，下载体检报告、读取乙肝结果与查询大学生医保记录 |
| [软件下载](../skills/njucli-software/SKILL.md) | 查询校园正版软件目录与下载链接，按指定路径保存官方安装包 |

CLI 与 MCP 共用业务方法、账号会话与结果核对。只读工具标为 `readOnlyHint: true`，写入工具标为 `false`，执行权限由宿主管理；升级后重新连接 MCP。奖学金、网上评教与荣誉称号均支持草稿保存与核对预览，并在用户明确确认后通过 CLI `--yes` 或 MCP `confirmed: true` 完成提交、撤回或删除；体育预约、付款与取消通过返回的官网链接办理。具体参数见对应 Skill，远端契约与验证范围见[校园服务接口](interface-evidence.md)。
