import { Option, type Command } from "commander";
import { z } from "zod";
import { handle, type CommandRuntime, type FormatOptions } from "../../../src/core/command.js";
import { AppError } from "../../../src/core/errors.js";
import { optionalPositiveInteger } from "../../../src/core/options.js";
import type { McpTool } from "../../../src/mcp/tools.js";
import { ACTIVITY_STATES, AWARD_KINDS, type ActivityState, type AwardKind, type YouthClient, type YouthDocument, type YouthListOptions, type YouthPage, type YouthRow, type YouthServices } from "./client.js";

type ListOpts = FormatOptions & { page?: string; size?: string; year?: string };
const listOpts = (o: ListOpts): YouthListOptions => ({ page: optionalPositiveInteger(o.page, "--page"), size: optionalPositiveInteger(o.size, "--size"), year: o.year });
const paging = (cmd: Command) => cmd.option("--page <page>", "页码，从 1 开始").option("--size <size>", "每页条数");

export function registerYouthCommands(program: Command, s: YouthServices, runtime: CommandRuntime): Command {
  const youth = program.command("youth").description("第二课堂、志愿服务、社会实践与社团");
  const h = (cmd: Command, fn: (...a: any[]) => Promise<{ data: unknown; text: string }>) => handle(cmd, runtime, fn);
  const run = s.run;

  h(youth.command("profile").description("查看当前身份与志愿者资料"), async () => {
    const data = await run((c) => c.profile());
    return { data, text: `${data.name} · ${data.studentId} · ${data.department}\n${docText(data.volunteer)}` };
  });
  h(youth.command("menus").description("列出当前账号的青年平台功能入口"), async () => {
    const data = await run((c) => c.menus());
    return { data, text: data.map((m) => `${m.name}\n${m.url}`).join("\n\n") };
  });
  h(youth.command("years").description("列出学年与筛选 ID"), async () => {
    const data = await run((c) => c.years());
    return { data, text: data.map((y) => `${y.id}  ${y.name}`).join("\n") };
  });
  h(youth.command("hours").description("查询已认定志愿时长与参与活动数").option("--year <id>", "学年 ID；省略为全部学年"), async (o: { year?: string }) => {
    const data = await run((c) => c.hours(o.year));
    return { data, text: `${data.year ?? "全部学年"}：志愿服务 ${data.hours} 小时，参与 ${data.activities} 次活动` };
  });
  h(paging(youth.command("activities [query]").description("查询志愿活动；--mine 查看自己的报名与时长")
    .option("--mine", "我的活动").option("--year <id>", "我的活动学年 ID")
    .addOption(new Option("--state <state>", "活动状态").choices(ACTIVITY_STATES).default("recruiting"))),
    async (query: string | undefined, o: ListOpts & { mine?: boolean; state: ActivityState }) => {
      const data = await run((c) => c.activities({ ...listOpts(o), query, mine: o.mine, state: o.state }));
      return { data, text: [`第 ${data.page} 页 · 共 ${data.total} 项`, ...data.items.map((i) => [
        `${i.name}（${i.id}）`, `${i.organizer} · ${i.location} · ${i.year ?? "未设置学年"}`,
        `活动：${dateText(i.startsAt)} — ${dateText(i.endsAt)}`, `报名：${dateText(i.registrationStartsAt)} — ${dateText(i.registrationEndsAt)}`,
        i.registrationId ? `报名记录 ${i.registrationId} · ${i.registrationStatus} · ${i.hours === null ? "时长待认定" : `${i.hours} 小时`}` : i.enrolled ? "已报名" : "未报名",
      ].join("\n"))].join("\n\n") };
    });
  detail("activity", "志愿活动说明与报名要求", (c, id) => c.activity(id));
  h(youth.command("enroll <id>").description("报名指定志愿活动并回读报名记录").requiredOption("--understanding <text>", "对本活动的认识")
    .requiredOption("--strengths <text>", "自我优势").requiredOption("--qq <number>", "QQ 号码").option("--password <password>", "活动报名密码（如需要）"),
    async (id: string, o: { understanding: string; strengths: string; qq: string; password?: string }) => {
      const data = await run((c) => c.enroll(id, o));
      return { data, text: `已报名：${data.name}\n报名记录 ${data.registrationId} · ${data.registrationStatus}` };
    });
  h(youth.command("cancel <registration-id>").description("取消指定志愿活动报名并回读确认"), async (id: string) => {
    const data = await run((c) => c.cancel(id));
    return { data, text: `已取消报名记录 ${data.registrationId}` };
  });
  h(youth.command("rate <registration-id>").description("评价已参加活动并回读确认").requiredOption("--stars <1-5>", "评价星级").requiredOption("--comment <text>", "评价内容"),
    async (id: string, o: { stars: string; comment: string }) => {
      const stars = optionalPositiveInteger(o.stars, "--stars")!;
      if (stars > 5) throw new AppError("INVALID_INPUT", "--stars 必须为 1 至 5");
      const data = await run((c) => c.rate(id, stars, o.comment));
      return { data, text: `已保存 ${data.stars} 星评价：${data.comment}` };
    });

  list("teams", "志愿服务组织", (c, o) => c.teams(o), "mc", true);
  detail("team", "志愿服务组织介绍", (c, id) => c.team(id));
  list("trainings", "志愿者培训与报名状态", (c, o) => c.trainings(o), "mc", true);
  for (const [name, desc, fn] of [
    ["training-enroll", "报名指定志愿者培训", (c: YouthClient, id: string) => c.enrollTraining(id)],
    ["training-cancel", "取消指定志愿者培训报名", (c: YouthClient, id: string) => c.cancelTraining(id)],
  ] as const) {
    h(youth.command(`${name} <id>`).description(desc), async (id: string) => {
      const data = await run((c) => fn(c, id));
      return { data, text: `${rowName(data, "mc")} · ${data.bmzt ? "已报名" : "未报名"}` };
    });
  }
  list("categories", "第二课堂申请类别、填报说明与开放时间", (c, o) => c.categories(o), "bt");
  list("applications", "我的第二课堂申请", (c, o) => c.applications(o), "mc");
  detail("application", "第二课堂申请内容与审核记录", (c, id) => c.application(id));
  list("transcript", "我的第二课堂成绩单明细", (c, o) => c.transcript(o), "mc", true);
  h(youth.command("transcript-export").description("下载我的第二课堂成绩单 PDF").requiredOption("--output <path>", "本地 PDF 输出文件"),
    async (o: { output: string }) => { const data = await run((c) => c.exportTranscript(o.output)); return { data, text: `已保存 ${data.path}（${data.bytes} 字节）` }; });
  list("courses", "青马课程报名中心", (c, o) => c.courses(o), "mc");
  detail("course", "青马课程说明", (c, id) => c.course(id));
  list("course-grades", "我的青马课程成绩", (c, o) => c.courseGrades(o), "xm");
  list("practices", "我的社会实践", (c, o) => c.practices(o), "tdmc");
  detail("practice", "我的社会实践详情", (c, id) => c.practice(id));
  list("practice-teams", "社会实践团队招募", (c, o) => c.practiceTeams(o), "tdmc", true, true);
  detail("practice-team", "社会实践团队介绍", (c, id) => c.practiceTeam(id));
  list("practice-resources", "社会实践资料库", (c, o) => c.practiceResources(o), "tdmc", true, true);
  detail("practice-resource", "社会实践资料详情", (c, id) => c.practiceResource(id));
  list("practice-journals", "我的社会实践行程记录", (c, o) => c.practiceJournals(o), "mc");

  h(paging(youth.command("clubs").description("全校社团与入社状态").option("--mine", "我加入的社团")
    .option("--category <id>", "社团类别 ID").option("--stars <stars>", "社团星级").option("--department <id>", "指导单位 ID")),
    async (o: ListOpts & { mine?: boolean; category?: string; stars?: string; department?: string }) => {
      const data = await run((c) => c.clubs({ ...listOpts(o), mine: o.mine, category: o.category, stars: o.stars, department: o.department }));
      return { data, text: pageText(data, "qc") };
    });
  detail("club", "社团介绍与入社要求", (c, id) => c.club(id));

  for (const [name, desc, fn, title, keyword] of [
    ["jobs", "实习岗位与我的报名", (c: YouthClient, o: YouthListOptions & { mine?: boolean | undefined }) => c.jobs(o), "mc", true],
    ["recruitments", "学生骨干招募与我的报名", (c: YouthClient, o: YouthListOptions & { mine?: boolean | undefined }) => c.recruitments(o), "gzz.name", false],
    ["tickets", "票务活动与我的票券", (c: YouthClient, o: YouthListOptions & { mine?: boolean | undefined }) => c.tickets(o), "mc", true],
  ] as const) {
    h(paging(youth.command(`${name}${keyword ? " [query]" : ""}`).description(desc).option("--mine", "查询我的记录")), async (...args: unknown[]) => {
      const query = keyword ? args[0] as string | undefined : undefined, o = args[keyword ? 1 : 0] as ListOpts & { mine?: boolean };
      const data = await run((c) => fn(c, { ...listOpts(o), query, mine: o.mine }));
      return { data, text: pageText(data, title) };
    });
  }
  h(paging(youth.command("awards").description("社会实践与志愿者评选记录").addOption(new Option("--kind <kind>", "team/report/student/advisor/volunteer").choices(AWARD_KINDS).default("student"))),
    async (o: ListOpts & { kind: AwardKind }) => { const data = await run((c) => c.awards(o.kind, listOpts(o))); return { data, text: pageText(data, "mc") }; });
  list("projects", "科创作品申报记录", (c, o) => c.projects(o), "mc");
  list("complaints", "我的志愿服务投诉记录", (c, o) => c.complaints(o), "tszz.mc");
  return youth;

  function list(name: string, desc: string, op: (c: YouthClient, o?: YouthListOptions) => Promise<YouthPage>, title: string, keyword = false, year = false) {
    const cmd = paging(youth.command(`${name}${keyword ? " [query]" : ""}`).description(desc));
    if (year) cmd.option("--year <id>", "学年 ID");
    h(cmd, async (...args: unknown[]) => {
      const query = keyword ? args[0] as string | undefined : undefined, o = args[keyword ? 1 : 0] as ListOpts;
      const data = await run((c) => op(c, { ...listOpts(o), query }));
      return { data, text: pageText(data, title) };
    });
  }
  function detail(name: string, desc: string, op: (c: YouthClient, id: string) => Promise<YouthDocument>) {
    h(youth.command(`${name} <id>`).description(desc), async (id: string) => { const data = await run((c) => op(c, id)); return { data, text: docText(data) }; });
  }
}

export function registerYouthTools(tool: McpTool, s: YouthServices): void {
  const youthPage = { page: z.number().int().min(1).optional(), size: z.number().int().min(1).optional() }, run = s.run;
  tool("youth_profile", "查询青年平台本人身份与志愿者资料。", {}, () => run((c) => c.profile()));
  tool("youth_menus", "列出青年平台当前账号的功能入口。", {}, () => run((c) => c.menus()));
  tool("youth_years", "列出志愿服务学年筛选 ID。", {}, () => run((c) => c.years()));
  tool("youth_hours", "查询已认定志愿服务总时长和活动次数；省略 year 查询全部学年。", { year: z.string().optional() }, ({ year }) => run((c) => c.hours(year)));
  tool("youth_activities", "分页查询志愿活动；mine 查询自己的报名记录与认定时长。", {
    ...youthPage, query: z.string().optional(), year: z.string().optional(), mine: z.boolean().optional(), state: z.enum(ACTIVITY_STATES).optional(),
  }, (o) => run((c) => c.activities(o)));
  for (const [name, desc, fn] of [
    ["teams", "志愿服务组织", (c: YouthClient, o: YouthListOptions) => c.teams(o)],
    ["trainings", "志愿者培训和报名状态", (c: YouthClient, o: YouthListOptions) => c.trainings(o)],
    ["transcript", "本人第二课堂成绩单明细", (c: YouthClient, o: YouthListOptions) => c.transcript(o)],
    ["practice_teams", "社会实践团队招募", (c: YouthClient, o: YouthListOptions) => c.practiceTeams(o)],
    ["practice_resources", "社会实践资料库", (c: YouthClient, o: YouthListOptions) => c.practiceResources(o)],
  ] as const) {
    tool(`youth_${name}`, `分页查询${desc}。`, { ...youthPage, query: z.string().optional(), year: z.string().optional() }, (o) => run((c) => fn(c, o)));
  }
  for (const [name, desc, fn] of [
    ["categories", "第二课堂申报类别、填报说明及开放时间", (c: YouthClient, o: YouthListOptions) => c.categories(o)],
    ["applications", "我的第二课堂申请", (c: YouthClient, o: YouthListOptions) => c.applications(o)],
    ["courses", "青马课程报名中心", (c: YouthClient, o: YouthListOptions) => c.courses(o)],
    ["course_grades", "我的青马课程成绩", (c: YouthClient, o: YouthListOptions) => c.courseGrades(o)],
    ["practices", "我的社会实践", (c: YouthClient, o: YouthListOptions) => c.practices(o)],
    ["practice_journals", "我的社会实践行程记录", (c: YouthClient, o: YouthListOptions) => c.practiceJournals(o)],
    ["projects", "科创作品申报记录", (c: YouthClient, o: YouthListOptions) => c.projects(o)],
    ["complaints", "我的志愿服务投诉记录", (c: YouthClient, o: YouthListOptions) => c.complaints(o)],
  ] as const) {
    tool(`youth_${name}`, `分页查询${desc}。`, youthPage, (o) => run((c) => fn(c, o)));
  }
  for (const [name, desc, fn] of [
    ["activity", "志愿活动详情", (c: YouthClient, id: string) => c.activity(id)],
    ["team", "志愿服务组织介绍", (c: YouthClient, id: string) => c.team(id)],
    ["application", "第二课堂申请详情", (c: YouthClient, id: string) => c.application(id)],
    ["course", "青马课程说明", (c: YouthClient, id: string) => c.course(id)],
    ["practice", "本人社会实践详情", (c: YouthClient, id: string) => c.practice(id)],
    ["practice_team", "社会实践团队介绍", (c: YouthClient, id: string) => c.practiceTeam(id)],
    ["practice_resource", "社会实践资料详情", (c: YouthClient, id: string) => c.practiceResource(id)],
    ["club", "社团介绍与入社要求", (c: YouthClient, id: string) => c.club(id)],
  ] as const) {
    tool(`youth_${name}`, `读取${desc}。`, { id: z.string().min(1) }, ({ id }) => run((c) => fn(c, id)));
  }
  tool("youth_clubs", "分页查询全校社团；mine 查询已加入的社团。", {
    ...youthPage, mine: z.boolean().optional(), category: z.string().optional(), stars: z.string().optional(), department: z.string().optional(),
  }, (o) => run((c) => c.clubs(o)));
  tool("youth_jobs", "分页查询实习岗位；mine 查询本人记录。", { ...youthPage, query: z.string().optional(), mine: z.boolean().optional() }, (o) => run((c) => c.jobs(o)));
  tool("youth_tickets", "分页查询票务活动；mine 查询本人记录。", { ...youthPage, query: z.string().optional(), mine: z.boolean().optional() }, (o) => run((c) => c.tickets(o)));
  tool("youth_recruitments", "分页查询学生骨干招募；mine 查询本人报名。", { ...youthPage, mine: z.boolean().optional() }, (o) => run((c) => c.recruitments(o)));
  tool("youth_awards", "查询社会实践或志愿者评选记录。", { ...youthPage, kind: z.enum(AWARD_KINDS).default("student") }, ({ kind, ...o }) => run((c) => c.awards(kind, o)));
  tool("youth_enroll", "报名指定志愿活动并回读报名记录。", { id: z.string().min(1), understanding: z.string().min(1), strengths: z.string().min(1), qq: z.string().min(1), password: z.string().optional() },
    ({ id, ...i }) => run((c) => c.enroll(id, i)), { destructiveHint: false });
  tool("youth_cancel", "取消指定志愿活动报名并回读；registrationId 来自我的活动记录。", { registrationId: z.string().min(1) }, ({ registrationId }) => run((c) => c.cancel(registrationId)), { destructiveHint: true });
  tool("youth_rate", "评价已参加的志愿活动并回读确认。", { registrationId: z.string().min(1), stars: z.number().int().min(1).max(5), comment: z.string().min(1) },
    ({ registrationId, stars, comment }) => run((c) => c.rate(registrationId, stars, comment)), { destructiveHint: true });
  tool("youth_training_enroll", "报名指定志愿者培训并回读。", { id: z.string().min(1) }, ({ id }) => run((c) => c.enrollTraining(id)), { destructiveHint: false });
  tool("youth_training_cancel", "取消指定志愿者培训报名并回读。", { id: z.string().min(1) }, ({ id }) => run((c) => c.cancelTraining(id)), { destructiveHint: true });
  tool("youth_transcript_export", "导出本人第二课堂成绩单，覆盖本地输出文件。", { output: z.string().min(1) }, ({ output }) => run((c) => c.exportTranscript(output)), { destructiveHint: true });
}

function rowName(row: YouthRow, field: string): string {
  let v: unknown = row;
  for (const k of field.split(".")) v = (v as Record<string, unknown> | null)?.[k];
  return typeof v === "string" ? v : String(row.id);
}
function pageText(page: YouthPage, title: string): string {
  const labels: Record<string, string> = { sqks: "申请开始", sqjs: "申请截止", sqyq: "申请要求", bmks: "报名开始", bmjs: "报名截止", bksqyy: "申请说明", sqsj: "申请时间", shsj: "审核时间", fwzsc: "志愿时长", fzrlxfs: "负责人联系方式", pxjj: "培训介绍", dqrsfksq: "可申请", bmzt: "已报名", syzt: "报名开放", dwMc: "指导单位", lbMc: "类别", sfrs: "已入社", sfksqrs: "可申请入社", rs: "人数" };
  const rows = page.items.map((r) => [`${rowName(r, title)}（${r.id}）`,
    ...Object.entries(r).filter(([k, v]) => Object.hasOwn(labels, k) && v !== null).map(([k, v]) => `${labels[k]}：${typeof v === "boolean" ? (v ? "是" : "否") : dateText(String(v))}`)].join("\n"));
  return `第 ${page.page} 页 · 共 ${page.total} 项\n${rows.length ? rows.join("\n\n") : "暂无记录"}`;
}
const dateText = (v: string | null) => !v ? "未设置" : /^\d{4}-\d{2}-\d{2}T/.test(v) ? new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short" }).format(new Date(v)) : v;
const docText = (d: YouthDocument) => `${d.text}\n\n${d.links.map((l) => `${l.text}: ${l.url}`).join("\n")}\n${d.url}`;
