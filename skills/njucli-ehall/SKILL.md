---
name: njucli-ehall
description: 查询南京大学教务与网上办事大厅 (e-Hall)，包括空闲教室、课表、成绩、考试、培养方案与日历导出，办理研究生选退课、网上评教、荣誉称号填写/提交/撤回/删除、假期行程填报与撤回、个人资料维护与更新及奖学金全流程办理。
---

# 教务与网上办事

正式电子成绩单和自助打印证明使用已安装的 `njucli-self-service` Skill，或统一 CLI 的 `njucli self-service items 成绩单`。本 Skill 的成绩查询用于查看课程成绩。

## 空闲教室

使用当前账号的 EHall 会话，按日期、校区和节次直接查询。

```bash
njucli ehall classroom-campuses --format json
njucli ehall classroom-buildings 3 --format json
njucli ehall classrooms tomorrow --campus 3 --period 5-8 --format json
njucli ehall classrooms today --campus 3 --period 5 --building 11 --format json
```

校区代码由 `classroom-campuses` 获取，教学楼代码由 `classroom-buildings` 获取。日期支持 `today`、`tomorrow`、`YYYY-MM-DD`，省略日期使用今天。`--period` 必填，填写单节或连续区间；结果表示整个区间均空闲，包含教室、教学楼、座位数和空闲时间。

一次返回全部匹配教室，`total` 为匹配总数。只读 MCP 对应 `ehall_classroom_campuses`、`ehall_classroom_buildings`、`ehall_classrooms`。接口与验证范围见[空闲教室接口](references/interfaces.md#空闲教室)。

## 研究生个人资料

查询、填写和管理南京大学研究生的学术与荣誉资料，包括论文、获奖、专利、著作和参与项目。支持上传证书等附件。

- `njucli ehall profile --format json`：查询已有资料记录（省略 kind 返回所有开放栏目）。
- `njucli ehall profile-fields <kind> --format json`：查询指定类别的表单字段和字典选项。
- `njucli ehall profile-add <kind> --input <file> [--attachment <file>] --format json`：新增一条个人资料。
- `njucli ehall profile-update <kind> <RECORD_ID> --input <file> [--attachment <file>] [--dry-run] --format json`：修改已有个人资料并保留其余记录。
- `njucli ehall profile-remove <kind> <RECORD_ID> --format json`：删除指定资料记录。

详细字段、验证逻辑与填写指引，请参阅 [个人资料填写](references/profile.md)。

## 课表查询与日历导出

```bash
njucli ehall today --format json
njucli ehall week --format json
njucli ehall next --format json
njucli ehall schedule --format json
njucli ehall graduate-schedule --format json
njucli ehall export ./schedule.ics --format json
```

本科课表用 `schedule` 查询，`today`、`week`、`next` 分别查看某日、本周和下一节课程；日期可填 `today`、`tomorrow` 或 `YYYY-MM-DD`。`export` 导出本科课表为 ICS 日历，同名文件会被覆盖。

研究生课表用 `graduate-schedule` 查询。课表可加 `--term 学期ID` 指定学期，省略时采用当前或默认学期；本科的学期 ID 从 `ehall terms` 获取。

按用户已知学籍选择入口。本科课表返回 `PERMISSION_DENIED` 表示应用权限不足，应核对学籍和入口；重复登录不会解决权限问题。只有 `AUTH_REQUIRED` 才需要恢复认证。

## 研究生成绩、考试与培养方案

```bash
njucli ehall grades --format json
njucli ehall exams --format json
njucli ehall plan --format json
```

`grades`（成绩）和 `exams`（考试安排）可加 `--term` 查询指定学期，省略时查询当前或默认学期；`plan` 查询研究生培养方案。

## 研究生选课与退课

```bash
njucli ehall available "关键词" --kind public --format json
njucli ehall select 教学班ID --kind public --format json
njucli ehall selected --format json
njucli ehall withdraw 教学班ID --format json
```

先查 `available`，方案内课程用 `--kind plan`，公选课用 `--kind public`。教学班 ID 来自结果中的 `classId`；提交选课时沿用同一类别。

退课先查 `selected`，再用对应的 `classId` 执行 `withdraw`。选退课结果不明确时，先查 `selected` 确认当前状态，再决定后续操作。

## 办事服务与假期行程

```bash
njucli ehall services "证明" --format json
njucli ehall link 应用ID --format json
njucli ehall tasks --kind todo --format json
njucli ehall applications --state active --format json
njucli ehall trip --format json
njucli ehall trip-withdraw --yes --format json
```

应用 ID 来自 `services` 的 `appId`，用 `link` 获取官网入口。查询宿舍申办、勤工助学等事项时，按事项名称检索，返回办理说明和官方链接，用户在对应页面完成办理。通用入口为[网上办事大厅](https://ehall.nju.edu.cn/)，操作说明见[官方指南](https://guide.nju.edu.cn/faq/33/07/c44791a537351/page.htm)。

`tasks` 查看任务（`--kind` 支持 `todo/done/started`）；`applications` 查看本人发起的审批（`--state` 支持 `active/completed/cancelled`）。

假期行程先用 `trip` 查询当前假期、已有登记与必填字段。留校、离返校及多段行程的具体填报参数见[行程填报](references/trip.md)。提交结果不明时先查 `trip` 确认。

## 研究生奖学金

```bash
njucli ehall scholarship list --format json
njucli ehall scholarship applications --format json
njucli ehall scholarship save --input ./draft.json --dry-run --format json
njucli ehall scholarship save --input ./draft.json --format json
njucli ehall scholarship submit 申请编号 --format json
njucli ehall scholarship withdraw 申请编号 --yes --format json
njucli ehall scholarship delete 申请编号 --yes --format json
```

使用 `scholarship list`、`show` 和 `form` 查询奖种、等级及填写模板。先用 `save --dry-run` 预览，再保存本人 `SHZT=0` 的草稿并回读确认；支持申请理由、社会实践、科研创新说明、联系方式及首次附件上传。已有附件保留，替换和删除在官网办理。参数及验证范围见[奖学金填写](references/scholarship.md)。

使用 `scholarship applications` 和 `application` 核对本人申请，状态采用远端原文；“待辅导员审核”表示流程仍在进行。大厅通用 `ehall applications` 的空结果不能判断奖学金未提交。奖学金申请按以下顺序办理：

1. 保存草稿并回读，使用 `scholarship submit 申请编号` 获取提交预览。
2. 向用户展示奖种、学年、等级、金额、申请理由、附件和返回的 `reviewUrl` 核对链接，请用户用对应账号进入“我的申请”核对，并明确询问“是否提交这份申请？”。
3. 等待用户针对这份申请明确同意提交。用户提出“申请一下”时先完成草稿和上述确认步骤；内容或目标变化后重新核对并询问。
4. 收到明确同意后执行 `njucli ehall scholarship submit 申请编号 --yes --format json`。MCP 使用 `ehall_scholarship_submit`，预览采用 `confirmed=false`，用户确认后设置 `confirmed=true`。
5. 依据回读结果报告申请编号与学校返回的审核状态。结果待确认时先查询该申请，再决定后续操作。

上述确认流程同样适用于官网页面和直接接口提交。

## 研究生网上评教

```bash
njucli ehall eval list --format json
njucli ehall eval history --term 20251 --format json
njucli ehall eval show 问卷ID --term 20251 --class 教学班ID --batch 批次ID --teacher 教师工号 --format json
njucli ehall eval save --class 教学班ID --teacher 教师工号 --preset highest --comment "授课认真" --dry-run --format json
njucli ehall eval submit --class 教学班ID --teacher 教师工号 --preset highest --comment "授课认真" --yes --format json
```

1. 先用 `eval list` 获取开放评教课程的 `classId`、`teacherId`、`batchId`、`questionnaireId` 和 `termId`；使用 `eval show` 读取问卷题目、各选项分值（`score`）以及已暂存明细。
2. `eval save` 与 `eval submit` 支持 `--preset highest`（自动匹配最高分选项）或 `second-highest`、`--comment` 统一填写开放题、以及 `--input ./eval.json` 逐题覆盖 `{ answers: { [questionId]: { score, text, reason, courseCode } } }`。
3. 先通过 `eval save --dry-run` 或不带 `--yes` 的 `eval submit` 生成打分预览并向用户确认，收到明确同意后加 `--yes`（或 MCP `confirmed=true`）提交并回读确认。

## 研究生荣誉称号

```bash
njucli ehall honor list --format json
njucli ehall honor form 称号代码 --format json
njucli ehall honor applications --format json
njucli ehall honor application 申请编号 --format json
njucli ehall honor save --input ./honor.json --dry-run --format json
njucli ehall honor save --input ./honor.json --format json
njucli ehall honor submit 申请编号 --yes --format json
njucli ehall honor withdraw 申请编号 --yes --format json
njucli ehall honor delete 申请编号 --yes --format json
```

1. 先用 `honor list` 和 `honor form` 查询开放个人荣誉称号与表单模板、默认联系方式及字数限制；`honor applications` 与 `honor application` 查询本人申请状态、审批节点与附件。
2. `honor save` 校验资格与输入后保存 `SHZT=0` 草稿（支持修改已有草稿及首次上传最多 3 个本地佐证材料），支持 `--dry-run` 预览。
3. 使用不带 `--yes` 的 `honor submit` 展示提交预览与核对链接，确认后加 `--yes` 提交；`honor withdraw` 与 `honor delete` 分别办理已提交申请撤回与草稿删除（均需 `--yes` 或 MCP `confirmed=true`）。

接口字段见[接口说明](references/interfaces.md)。
