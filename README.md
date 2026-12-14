<p align="center">
  <img src="docs/assets/logo.svg" alt="NjuCLI Logo" width="88" />
</p>

# NjuCLI

**让 AI 帮你处理南大校园日常。**

[![CI](https://github.com/MarcWebber/njucli/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/MarcWebber/njucli/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-5FA04E?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![License: Personal Use](https://img.shields.io/badge/License-Personal_Use-blue)](LICENSE)

南京大学校园服务套件，包含 22 个独立业务 Skill、328 条原子 CLI 命令与按 21 个业务域读写聚合的 38 个 MCP 工具（覆盖 329 项操作）。功能覆盖统一认证、教务办事、课程作业、邮件云盘、表格论文、就业招聘与校园生活。

## 宣传片

https://github.com/user-attachments/assets/866ce3ba-3eaf-4c8b-a372-562936c23fb2

短片展示本地 Agent 一句话安装 NjuCLI Skills、跨平台整理组会资料，以及校园登录态自动恢复，同时演示 NJUWeb 的工作模板、定时任务、成果预览与从一键反馈到自动研发的流程。在上方播放器直接播放画面与配乐，或按[一键安装](#一键安装)开始体验。

配乐为 Kevin MacLeod 的《Funky Chunk》，按片长剪辑并调整音量。[原曲](https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1500054) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

## 一键安装

准备 Node.js 20+（含 npm）、Git、curl 和 Bash，在终端运行：

```bash
curl -fsSL https://raw.githubusercontent.com/MarcWebber/njucli/main/scripts/install.sh | bash
```

**一次安装整个 Skills 套件。** `njucli` 注册为全局命令，全部业务 Skill 一起安装到 `~/.codex/skills/njucli/`；设置 `CODEX_HOME` 时使用其 `skills/njucli/`。每个 Skill 保留自己的 `SKILL.md` 和能力说明，AI 按任务选择。后续用 `njucli upgrade` 一起更新。

## 让 AI 帮你安装

把下面这段话发给能执行本机终端命令的 AI 助手：

```text
请帮我安装 NjuCLI，仓库地址：
https://github.com/MarcWebber/njucli

先阅读仓库 README，检查安装环境，按一键安装方式全局安装 NjuCLI 和完整的 Skills 套件。
完成后确认 njucli 命令可用、全局 skills/njucli/ 下各业务的 SKILL.md 可读取，并做一次公开镜像查询验证。告诉我安装位置和验证结果。
```

安装后重新打开 AI 会话即可读取套件。首次使用个人校园服务时，按[认证说明](skills/njucli-auth/SKILL.md)完成本人登录；公开镜像、机构名录、南哪咸鱼与就业信息可直接查询。支持 Codex、Claude Code 原生插件与 WorkBuddy 等 AI 客户端接入，配置方法见[AI 客户端接入](docs/ai-plugin.md)。

## 业务能力

| 场景 | 你可以交给 AI 的任务 |
| --- | --- |
| 认证与账号 | [登录统一身份认证、管理多账号隔离、后台保活与登录后自启动](skills/njucli-auth/SKILL.md) |
| 上课与教务 | [查询课表、成绩、考试、培养方案与空闲教室，办理研究生选退课、网上评教、个人资料维护、假期行程、荣誉称号与奖学金全流程](skills/njucli-ehall/SKILL.md)，操作[软件学院教学平台](skills/njucli-se/SKILL.md)与[智汇南雍](skills/njucli-lms/SKILL.md)的课程、测试、文件与作业提交管理 |
| 邮件与文件 | [收发校园邮件、附件与切换多邮箱](skills/njucli-mail/SKILL.md)，[管理南大云盘文件分享、SeaDoc 在线文档、图表与白板](skills/njucli-box/SKILL.md)，[创建、读写与维护协同表格、上传文件及提交外部应用表单](skills/njucli-table/SKILL.md) |
| 学习与写作 | [检索图书馆藏书、续借、预约与跨校区委托](skills/njucli-library/SKILL.md)，[预约与取消图书馆研修间](skills/njucli-library-room/SKILL.md)，[撰写、上传素材并编译 LaTeX 论文](skills/njucli-tex/SKILL.md)，[查询与下载校园正版软件](skills/njucli-software/SKILL.md) |
| 校园生活 | [查询校园通知、食堂信息、开源镜像与今日汇总](skills/njucli-campus/SKILL.md)，[检索南哪咸鱼二手、租房与互助帖子](skills/njucli-market/SKILL.md)，[查询历年体测成绩与体育场馆](skills/njucli-sports/SKILL.md)，查看[校园卡余额与账单](skills/njucli-pay/SKILL.md)和[宿舍电费绑定与充值记录](skills/njucli-dorm/SKILL.md) |
| 就医与医保 | [预约与取消校医院项目、查询及下载体检报告、读取乙肝结果与大学生医保记录](skills/njucli-hospital/SKILL.md) |
| 校园事务 | [查询青年平台志愿时长、活动与第二课堂成绩单，办理报名与取消](skills/njucli-youth/SKILL.md)，[查询校招岗位、招聘简章、宣讲会、双选会、公告与就业日历](skills/njucli-job/SKILL.md)，[申请电子成绩单、纸质证明与查询云打印](skills/njucli-self-service/SKILL.md)，[提交 IT 侠维修预约、查询进度与取消](skills/njucli-itxia/SKILL.md)，[检索院系机构、教师联系方式与后勤电话](skills/njucli-institution/SKILL.md) |

全部业务位于 [Skills 目录](skills/)。使用前提与验证范围随各 Skill 维护。

## 接入与文档

支持读取本地 Skill 并执行命令的 AI 助手可使用完整套件；支持本地 stdio MCP 的客户端可直接调用按 21 个业务域聚合的 38 个读写工具（包含 `njucli_help` 按需检索参数 Schema），并支持通过 `njucli mcp --domains <域列表>` 按需挂载指定业务域。

| 文档 | 说明 |
| --- | --- |
| [AI 客户端接入](docs/ai-plugin.md) | MCP 聚合配置、21 个业务域工具对照与 22 个 Skill 工作流程 |
| [安装与维护](docs/installation.md) | 全局环境要求、Claude Code 原生插件安装、升级与校验 |
| [WorkBuddy 教程](docs/workbuddy.md) | WorkBuddy 客户端的 MCP 与 Skills 完整配置步骤 |
| [校园服务接口](docs/interface-evidence.md) | 各业务远端契约、会话交接说明与验证范围索引 |
| [参与贡献](CONTRIBUTING.md) | 分支规范、本地检查要求、CI 规则与实现约定 |
| [问题反馈](https://github.com/MarcWebber/njucli/issues) | 提交使用问题与功能建议 |

## 用户群

[点击加入飞书用户群](https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=87fo9eba-3f77-44fd-b69e-f344d30bbf32&qr_code=true)，交流用法、反馈问题和获取更新。

<img src="docs/assets/njucli-user-group.jpg" alt="NjuCLI 用户群二维码" width="200" />

扫码加入 NjuCLI 用户群，也可使用上方链接。

## 许可证

[个人使用许可证](LICENSE)：允许非商业个人学习和本人校园事务使用；学校、机构及商业用途须另获书面授权。

## 关联项目

- [NJUWeb](https://github.com/MarcWebber/njuweb)：网页入口，提供用户登录、任务管理与成果交付。
- [NJURunner](https://github.com/MarcWebber/njurunner)：执行节点，在 Docker 沙箱中运行校园任务并返回结果。
