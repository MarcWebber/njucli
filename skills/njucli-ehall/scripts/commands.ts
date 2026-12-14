import { readFile } from "node:fs/promises";
import type { Command } from "commander";
import { z } from "zod";
import { handle, type CommandRuntime, type FormatOptions } from "../../../src/core/command.js";
import { parseCampusDate } from "../../../src/core/dates.js";
import { AppError } from "../../../src/core/errors.js";
import { defined, parseInput, pickEnum, readJsonInput, requiredText } from "../../../src/core/guards.js";
import { optionalPositiveInteger } from "../../../src/core/options.js";
import type { McpTool } from "../../../src/mcp/tools.js";
import { GraduateAcademicClient } from "./academic-client.js";
import { ClassroomClient, classroomQuerySchema } from "./classrooms.js";
import { EHALL_APPLICATION_STATES, EHALL_TASK_KINDS, EHallPortalClient, serviceLink } from "./client.js";
import { EvaluationClient, evaluationWriteSchema } from "./evaluation.js";
import { HonorClient, honorActionSchema, honorDraftSchema } from "./honor.js";
import { EHallProfileClient, PROFILE_KINDS, profileInputSchema } from "./profile.js";
import { ScholarshipClient, scholarshipDraftSchema, scholarshipSubmitSchema } from "./scholarship.js";
import { COURSE_SELECTION_KINDS } from "./selection-client.js";
import type { EHallServices } from "./services.js";
import type { CourseOccurrence, CourseSchedule } from "./timetable-client.js";
import { EHallTripClient, tripInputSchema } from "./trip.js";

const NONE = "无";
const listText = <T>(items: T[], format: (item: T) => string) => items.length ? items.map(format).join("\n") : NONE;
const json = (data: unknown) => ({ data, text: JSON.stringify(data, null, 2) });
const pageArgs = (o: { page?: string; pageSize?: string }) => [optionalPositiveInteger(o.page, "--page"), optionalPositiveInteger(o.pageSize, "--page-size")] as const;
const profileKind = (v: string) => pickEnum(v, PROFILE_KINDS, "资料类别");

export function registerEHallCommands(program: Command, s: EHallServices, runtime: CommandRuntime): Command {
  const ehall = program.command("ehall").description("教务、课表、选课、个人资料与办事大厅");
  const h = (cmd: Command, fn: (...a: any[]) => Promise<{ data: unknown; text: string }>) => handle(cmd, runtime, fn);
  const run = s.run;

  h(ehall.command("classroom-campuses").description("查询空闲教室服务的校区代码"), async () => {
    const data = await run((r) => new ClassroomClient(r).classroomCampuses());
    return { data, text: data.map((r) => `${r.id} ${r.name}`).join("\n") || "暂无可查询校区" };
  });
  h(ehall.command("classroom-buildings <campus>").description("查询指定校区的教学楼代码"), async (campus: string) => {
    const data = await run((r) => new ClassroomClient(r).classroomBuildings(requiredText(campus, "校区代码")));
    return { data, text: data.map((r) => `${r.id} ${r.name}`).join("\n") || "暂无教学楼" };
  });
  h(ehall.command("classrooms [date]").description("查询指定日期、连续节次内均空闲的教室，默认今天")
    .requiredOption("--campus <id>", "校区代码，见 classroom-campuses")
    .requiredOption("--period <range>", "单节或连续节次，如 5 或 5-8")
    .option("--building <id>", "教学楼代码，见 classroom-buildings"),
    async (date: string | undefined, o: FormatOptions & { campus: string; period: string; building?: string }) => {
      const input = parseInput(classroomQuerySchema, { ...o, date });
      const data = await run((r) => new ClassroomClient(r).classrooms({ ...input, date: parseCampusDate(input.date) }));
      return { data, text: [`${data.date} 第 ${data.period} 节：共 ${data.total} 间空闲教室`,
        ...data.items.map((r) => [r.name, r.building, r.type, r.seats === null ? null : `${r.seats} 座`, r.time].filter(Boolean).join(" | "))].join("\n") };
    });

  h(ehall.command("profile [kind]").description("查询研究生论文、获奖、专利、著作和导师项目"), async (kind?: string) => {
    const data = await run((r) => new EHallProfileClient(r).profile(kind === undefined ? undefined : profileKind(kind)));
    return { data, text: data.categories.map((c) => [
      `${c.name}：${c.records.length} 条；${c.editable ? "可补充" : "当前只读"}${c.requiresReview ? "；需审核" : ""}`,
      ...c.records.flatMap((rec) => [
        `\n${rec.title}\n编号：${rec.id}`,
        ...c.fields.filter((f) => f.name !== "title" && rec.values[f.name] !== undefined)
          .map((f) => `  ${f.label}：${typeof rec.values[f.name] === "boolean" ? (rec.values[f.name] ? "是" : "否") : rec.values[f.name]}`),
        ...(rec.attachmentToken ? [`  附件编号：${rec.attachmentToken}`] : []),
      ]),
    ].join("\n")).join("\n\n") || "当前账号没有开放的资料栏目" };
  });
  h(ehall.command("profile-fields <kind>").description("查询个人资料必填字段、官网选项和附件支持"), async (kind: string) => {
    const data = await run((r) => new EHallProfileClient(r).profileFields(profileKind(kind)));
    return { data, text: [
      `${data.name}：${data.editable ? "可补充" : "当前只读"}${data.requiresReview ? "；保存后需在官网提交审核" : ""}`,
      ...data.fields.map((f) => `${f.name}：${f.label}${f.required ? f.requiredWhen ? `（published=${f.requiredWhen.published} 时必填）` : "（必填）" : ""}；${f.type}${f.choices ? `；${f.choices.map((c) => `${c.name} (${c.id})`).join("、")}` : ""}`),
      `附件：${data.attachments ? "可用 --attachment 提供本地文件" : "此栏目未开放"}`,
      ...(data.kind === "papers" ? ["published=true 时填写 publishedOn；published=false 时填写 acceptedOn。"] : []),
    ].join("\n") };
  });
  h(ehall.command("profile-add <kind>").description("新增一条个人资料，保留已有记录并回读核对")
    .requiredOption("--input <file>", "新增资料的 JSON 文件").option("--attachment <file...>", "佐证材料文件，可提供多个")
    .option("--dry-run", "校验资料并预览，正式记录和附件均不写入"),
    async (kind: string, o: FormatOptions & { input: string; attachment?: string[]; dryRun?: boolean }) => {
      const parsed = profileInputSchema.safeParse(JSON.parse(await readFile(o.input, "utf8")) as unknown);
      if (!parsed.success) throw new AppError("INVALID_INPUT", "资料 JSON 应为字段对象，字段值使用文本、数值或布尔值");
      const data = await run((r) => new EHallProfileClient(r).addProfile(profileKind(kind), parsed.data, o.attachment, o.dryRun));
      return { data, text: data.submitted
        ? `${data.plan.name}已保存并核对：${data.record.title}\n编号：${data.record.id}${data.plan.requiresReview ? "\n请在官网提交审核；当前结果表示资料已保存。" : ""}`
        : `${data.plan.name}预览通过：${data.plan.values.title}\n原有 ${data.plan.previousCount} 条记录将保留；附件 ${data.plan.attachments.length} 个。` };
    });
  h(ehall.command("profile-update <kind> <id>").description("更新本人一条个人资料（保留其余记录并回读核对）")
    .requiredOption("--input <file>", "更新字段的 JSON 文件").option("--attachment <file...>", "佐证材料文件，可提供多个")
    .option("--dry-run", "校验修改并预览，正式记录和附件均不写入"),
    async (kind: string, id: string, o: FormatOptions & { input: string; attachment?: string[]; dryRun?: boolean }) => {
      const parsed = profileInputSchema.safeParse(JSON.parse(await readFile(o.input, "utf8")) as unknown);
      if (!parsed.success) throw new AppError("INVALID_INPUT", "资料 JSON 应为字段对象，字段值使用文本、数值或布尔值");
      const data = await run((r) => new EHallProfileClient(r).updateProfile(profileKind(kind), requiredText(id, "资料编号"), parsed.data, o.attachment, o.dryRun));
      return { data, text: data.updated
        ? `${data.plan.name}已更新并核对：${data.record.title}\n编号：${data.record.id}`
        : `${data.plan.name}修改预览通过：${data.plan.id}\n附件 ${data.plan.attachments.length} 个。` };
    });
  h(ehall.command("profile-remove <kind> <id>").description("删除本人维护的一条资料并回读核对"), async (kind: string, id: string) => {
    const data = await run((r) => new EHallProfileClient(r).removeProfile(profileKind(kind), id));
    return { data, text: `已删除并核对：${data.title}\n编号：${data.id}` };
  });

  const sch = ehall.command("scholarship").description("研究生奖学金查询、草稿保存与提交");
  for (const [name, desc, fn] of [
    ["list", "查询奖种与开放时间", (c: ScholarshipClient, p?: number, ps?: number) => c.scholarships(p, ps)],
    ["applications", "查询本人奖学金申请与审核状态", (c: ScholarshipClient, p?: number, ps?: number) => c.scholarshipApplications(p, ps)],
  ] as const) {
    h(sch.command(name).description(desc).option("--page <page>", "页码").option("--page-size <size>", "每页条数"),
      async (o: FormatOptions & { page?: string; pageSize?: string }) => json(await run<unknown>((r) => fn(new ScholarshipClient(r), ...pageArgs(o)))));
  }
  for (const [name, desc, fn] of [
    ["show", "查询奖种说明与等级", (c: ScholarshipClient, id: string) => c.scholarship(id)],
    ["application", "读取本人的申请详情和可填写内容", (c: ScholarshipClient, id: string) => c.scholarshipApplication(id)],
  ] as const) {
    h(sch.command(`${name} <id>`).description(desc), async (id: string) => json(await run<unknown>((r) => fn(new ScholarshipClient(r), id))));
  }
  h(sch.command("form <awardId>").description("读取奖种填写模板、等级与开放批次").requiredOption("--category <category>", "官网申请分类代码（1 至 6）"),
    async (awardId: string, o: { category: string }) => {
      if (!/^[1-6]$/.test(o.category)) throw new AppError("INVALID_INPUT", "分类代码须为 1 至 6");
      return json(await run((r) => new ScholarshipClient(r).scholarshipForm(awardId, o.category)));
    });
  h(sch.command("save").description("填写并保存奖学金草稿，保持未提交状态").requiredOption("--input <file>", "草稿 JSON 文件").option("--dry-run", "读取并核对填写内容，仅预览"),
    async (o: { input: string; dryRun?: boolean }) => {
      const input = await readJsonInput(o.input, scholarshipDraftSchema, "草稿文件");
      const data = await run((r) => new ScholarshipClient(r).saveScholarshipDraft(input, o.dryRun));
      return { data, text: `${data.saved ? `草稿已保存并回读确认\n核对链接：${data.reviewUrl}\n${data.nextStep}` : "草稿填写预览"}\n${JSON.stringify(data, null, 2)}` };
    });
  h(sch.command("submit <applicationId>").description("预览本人奖学金申请；用户确认后提交草稿并回读")
    .option("--yes", "用户已核对内容及官网链接，并明确同意提交").option("--dry-run", "读取申请预览和官网核对链接"),
    async (applicationId: string, o: { yes?: boolean; dryRun?: boolean }) => {
      const p = scholarshipSubmitSchema.safeParse({ applicationId, confirmed: Boolean(o.yes) && !o.dryRun });
      if (!p.success) throw new AppError("INVALID_INPUT", "请提供有效的申请编号");
      const data = await run((r) => new ScholarshipClient(r).submitScholarship(p.data.applicationId, p.data.confirmed));
      return { data, text: `${data.submitted ? "申请已提交并回读确认" : "申请提交预览"}\n核对链接：${data.reviewUrl}\n${JSON.stringify(data, null, 2)}` };
    });
  for (const [name, desc, yesDesc, fn] of [
    ["withdraw", "撤回可撤回的本人奖学金申请", "确认撤回奖学金申请", (c: ScholarshipClient, id: string, yes: boolean) => c.withdrawScholarship(id, yes)],
    ["delete", "删除本人未提交的奖学金草稿（不可恢复）", "确认删除奖学金草稿", (c: ScholarshipClient, id: string, yes: boolean) => c.deleteScholarship(id, yes)],
  ] as const) {
    h(sch.command(`${name} <applicationId>`).description(desc).option("--yes", yesDesc).option("--dry-run", "仅预览并核对状态"),
      async (applicationId: string, o: { yes?: boolean; dryRun?: boolean }) => {
        const p = scholarshipSubmitSchema.safeParse({ applicationId, confirmed: Boolean(o.yes) && !o.dryRun });
        if (!p.success) throw new AppError("INVALID_INPUT", "请提供有效的申请编号");
        return json(await run<unknown>((r) => fn(new ScholarshipClient(r), p.data.applicationId, p.data.confirmed)));
      });
  }

  const evalCmd = ehall.command("eval").description("研究生网上评教查询、自动填写与提交");
  h(evalCmd.command("list").description("查询当前开放的待评教与已评教课程"), async () => {
    const data = await run((r) => new EvaluationClient(r).evaluations());
    return { data, text: data.items.map((i) => `${i.completed ? "[已评]" : "[未评]"} ${i.courseCode} ${i.courseName} | ${i.teacherName} (${i.teacherId}) | 班级:${i.classId} | 批次:${i.batchId} | 问卷:${i.questionnaireId}`).join("\n") || "当前无开放评教课程" };
  });
  h(evalCmd.command("history").description("查询历年网上评教记录").option("--term <term>", "学年学期代码，如 20251").option("--page <page>", "页码").option("--size <size>", "每页条数"),
    async (o: { term?: string; page?: string; size?: string }) => {
      const data = await run((r) => new EvaluationClient(r).evaluationHistory(o.term, optionalPositiveInteger(o.page, "--page"), optionalPositiveInteger(o.size, "--size")));
      return { data, text: data.items.map((i) => `${i.term} | ${i.courseName} (${i.teacherName}) | ${i.status} | 分数:${i.score ?? "-"} | ${i.submittedAt}`).join("\n") || "暂无评教历史记录" };
    });
  h(evalCmd.command("show <questionnaireId>").description("读取评教问卷题目、选项及已有填报内容").requiredOption("--term <term>", "学年学期代码，如 20251")
    .option("--class <classId>", "教学班代码 BJDM，用于回读已有明细").option("--batch <batchId>", "评教批次 WID").option("--teacher <teacherId>", "任课教师职工号"),
    async (questionnaireId: string, o: { term: string; class?: string; batch?: string; teacher?: string }) =>
      json(await run((r) => new EvaluationClient(r).evaluationForm(defined({
        questionnaireId: requiredText(questionnaireId, "问卷编号"), termId: requiredText(o.term, "学年学期代码"),
        classId: o.class, batchId: o.batch, teacherId: o.teacher,
      })))));
  for (const [name, desc, hasYes] of [
    ["save", "填写并暂存评教草稿（未正式提交）", false],
    ["submit", "预览或正式提交课程评教（不可撤回，须 --yes 确认）", true],
  ] as const) {
    const cmd = evalCmd.command(name).description(desc).requiredOption("--class <classId>", "教学班代码 BJDM").requiredOption("--teacher <teacherId>", "任课教师职工号")
      .option("--batch <batchId>", "评教批次 WID").option("--preset <preset>", "自动评分预设：highest 或 second-highest")
      .option("--comment <text>", "简答题统一评语").option("--input <file>", "逐题作答 JSON 文件");
    if (hasYes) cmd.option("--yes", "确认正式提交评教");
    cmd.option("--dry-run", hasYes ? "仅预览，不提交" : "校验并生成填写预览，不写入远端");
    h(cmd, async (o: { class: string; teacher: string; batch?: string; preset?: string; comment?: string; input?: string; yes?: boolean; dryRun?: boolean }) => {
      const fileData = o.input ? await readJsonInput(o.input, z.record(z.string(), z.unknown()), "评教 JSON 文件") : {};
      const input = parseInput(evaluationWriteSchema, { ...fileData, ...defined({ classId: o.class, teacherId: o.teacher, batchId: o.batch, preset: o.preset, comment: o.comment }) });
      return json(await run<unknown>((r) => hasYes ? new EvaluationClient(r).submitEvaluation(input, Boolean(o.yes) && !o.dryRun) : new EvaluationClient(r).saveEvaluation(input, Boolean(o.dryRun))));
    });
  }

  const honor = ehall.command("honor").description("研究生荣誉称号查询、草稿填报与确认提交");
  h(honor.command("list").description("查询当前开放的个人荣誉称号").option("--page <page>", "页码").option("--size <size>", "每页条数"),
    async (o: { page?: string; size?: string }) => {
      const data = await run((r) => new HonorClient(r).honors(optionalPositiveInteger(o.page, "--page"), optionalPositiveInteger(o.size, "--size")));
      return { data, text: data.items.map((i) => `${i.honorId} | ${i.name} | ${i.academicYear} | ${i.opensAt}~${i.closesAt}`).join("\n") || "当前无开放荣誉称号" };
    });
  h(honor.command("form <honorId>").description("读取荣誉称号申报模板、默认联系方式与字段限制"),
    async (honorId: string) => json(await run((r) => new HonorClient(r).honorForm(requiredText(honorId, "荣誉称号代码")))));
  h(honor.command("applications").description("查询本人荣誉称号申请与审核状态").option("--page <page>", "页码").option("--size <size>", "每页条数"),
    async (o: { page?: string; size?: string }) => {
      const data = await run((r) => new HonorClient(r).honorApplications(optionalPositiveInteger(o.page, "--page"), optionalPositiveInteger(o.size, "--size")));
      return { data, text: data.items.map((i) => `${i.applicationId} | ${i.name} | ${i.status} (${i.statusCode}) | ${i.appliedAt}`).join("\n") || "暂无荣誉称号申请记录" };
    });
  h(honor.command("application <id>").description("查询本人荣誉称号申请详情、审批意见与附件"),
    async (id: string) => json(await run((r) => new HonorClient(r).honorApplication(requiredText(id, "申请编号")))));
  h(honor.command("save").description("填写并保存个人荣誉称号草稿，保持未提交状态").requiredOption("--input <file>", "草稿 JSON 文件").option("--dry-run", "校验资格与内容，仅预览"),
    async (o: { input: string; dryRun?: boolean }) => {
      const input = await readJsonInput(o.input, honorDraftSchema, "荣誉称号草稿文件");
      const data = await run((r) => new HonorClient(r).saveHonorDraft(input, Boolean(o.dryRun)));
      return { data, text: `${data.saved ? `荣誉称号草稿已保存并回读确认\n核对链接：${data.reviewUrl}\n${data.nextStep}` : "荣誉称号草稿预览"}\n${JSON.stringify(data, null, 2)}` };
    });
  for (const [name, desc, yesDesc, fn] of [
    ["submit", "预览或正式提交荣誉称号草稿（须 --yes 确认）", "确认正式提交荣誉称号申请", (c: HonorClient, id: string, yes: boolean) => c.submitHonor(id, yes)],
    ["withdraw", "撤回可撤回的本人荣誉称号申请", "确认撤回荣誉称号申请", (c: HonorClient, id: string, yes: boolean) => c.withdrawHonor(id, yes)],
    ["delete", "删除本人未提交的荣誉称号草稿（不可恢复）", "确认删除荣誉称号草稿", (c: HonorClient, id: string, yes: boolean) => c.deleteHonor(id, yes)],
  ] as const) {
    h(honor.command(`${name} <applicationId>`).description(desc).option("--yes", yesDesc).option("--dry-run", "仅预览并核对状态"),
      async (applicationId: string, o: { yes?: boolean; dryRun?: boolean }) => {
        const p = honorActionSchema.safeParse({ applicationId, confirmed: Boolean(o.yes) && !o.dryRun });
        if (!p.success) throw new AppError("INVALID_INPUT", "请提供有效的申请编号");
        return json(await run<unknown>((r) => fn(new HonorClient(r), p.data.applicationId, p.data.confirmed)));
      });
  }

  h(ehall.command("trip").description("查询研究生节假日行程登记、默认联系方式与缺失信息"), async () => {
    const data = await run((r, d) => new EHallTripClient(r, d).trip());
    return { data, text: [
      `${data.holiday?.name ?? "行程登记"}：${({ open: "待填报", submitted: "已登记", closed: "当前无需登记" })[data.status]}`,
      ...(data.holiday ? [`假期：${data.holiday.from} 至 ${data.holiday.to}；登记截止：${data.holiday.deadline}`, `假期编号：${data.holiday.id}`] : []),
      data.missing.length ? `需补充：${data.missing.join("、")}` : "联系方式可复用已有登记；填写本次行程即可。",
      ...data.records.flatMap((r) => [`登记 ${r.id}：${r.stayOnCampus ? "全程留校" : `${r.from} 至 ${r.to}`}`,
        ...r.stops.map((st) => `  ${st.from} 至 ${st.to}：${st.destination}，${st.address}，${st.transport}${st.serviceNumber ? ` ${st.serviceNumber}` : ""}`)]),
    ].join("\n") };
  });
  h(ehall.command("trip-submit").description("提交研究生节假日行程并回读核对")
    .option("--stay", "假期全程留校").option("--from <date>", "离校日期 YYYY-MM-DD").option("--to <date>", "返校日期 YYYY-MM-DD")
    .option("--destination <place>", "目的地市或区县").option("--address <address>", "目的地详细地址，具体到门牌号")
    .option("--transport <transport>", "交通方式").option("--service-number <number>", "车次、航班号或班次")
    .option("--return-transport <transport>", "返校交通方式").option("--phone <phone>", "更新本人手机号，默认复用已有资料")
    .option("--emergency-contact <name>", "更新紧急联系人").option("--emergency-phone <phone>", "更新紧急联系电话")
    .option("--on-campus", "目前住校").option("--off-campus", "目前不住校").option("--residence <address>", "目前校外居住地址")
    .option("--holiday <id>", "指定假期编号，默认当前开放假期").option("--input <file>", "多段复杂行程的 JSON 文件，可选")
    .option("--dry-run", "读取默认信息并检查完整行程，返回预览"),
    async (o: Record<string, unknown> & { input?: string; stay?: boolean; onCampus?: boolean; offCampus?: boolean; dryRun?: boolean }) => {
      let parsed;
      if (o.input) {
        if (Object.entries(o).some(([k, v]) => !["input", "dryRun", "format"].includes(k) && v !== undefined)) throw new AppError("INVALID_INPUT", "--input 与直接填写行程的参数不能同时使用");
        parsed = await readJsonInput(o.input, tripInputSchema, "行程文件");
      } else {
        const hasTrip = ["from", "to", "destination", "address", "transport", "serviceNumber", "returnTransport"].some((k) => o[k] !== undefined);
        if (o.stay && hasTrip) throw new AppError("INVALID_INPUT", "--stay 不能与外出行程参数同时使用");
        if (!o.stay && !hasTrip) throw new AppError("INVALID_INPUT", "请说明本次行程：全程留校用 --stay；外出提供 --from、--to、--destination、--address、--transport");
        if (o.onCampus && o.offCampus) throw new AppError("INVALID_INPUT", "--on-campus 与 --off-campus 不能同时使用");
        parsed = parseInput(tripInputSchema, {
          holidayId: o.holiday, stayOnCampus: o.stay ?? false, phone: o.phone, emergencyContact: o.emergencyContact, emergencyPhone: o.emergencyPhone,
          onCampus: o.onCampus ? true : o.offCampus ? false : undefined, residence: o.residence,
          trips: o.stay ? [] : [{ returnTransport: o.returnTransport, stops: [{ from: o.from, to: o.to, destination: o.destination, address: o.address, transport: o.transport, serviceNumber: o.serviceNumber }] }],
        });
      }
      const data = await run((r, d) => new EHallTripClient(r, d).submitTrip(parsed, o.dryRun));
      return { data, text: data.submitted ? `${data.plan.holiday.name}行程已提交并核对，登记编号：${data.recordId}` : [
        `${data.plan.holiday.name}行程检查通过（预览）：${data.plan.stayOnCampus ? "全程留校" : `${data.plan.trips.length} 段离返校行程`}`,
        ...data.plan.trips.flatMap((t) => t.stops.map((st) => `${st.from} 至 ${st.to}：${st.destination.name}，${st.address}，${st.transport.name}${st.serviceNumber ? ` ${st.serviceNumber}` : ""}`)),
      ].join("\n") };
    });
  h(ehall.command("trip-withdraw").description("撤回已提交的当前假期行程登记（须 --yes 确认）").option("--yes", "确认撤回当前假期行程").option("--dry-run", "仅预览当前登记与撤回信息"),
    async (o: { yes?: boolean; dryRun?: boolean }) => json(await run((r, d) => new EHallTripClient(r, d).withdrawTrip(Boolean(o.yes) && !o.dryRun))));

  h(ehall.command("services [query]").description("搜索可用服务入口"), async (query?: string) => {
    const data = await run((r) => new EHallPortalClient(r).services(query));
    return { data, text: listText(data, (i) => `${i.available ? "可用" : "无权限"}\t${i.name}\t${i.appId}`) };
  });
  h(ehall.command("tasks").description("查询待办、已办或我发起的任务").option("--kind <kind>", "任务类型：todo、done 或 started", "todo").option("--page <page>", "页码").option("--page-size <size>", "每页条数"),
    async (o: { kind: string; page?: string; pageSize?: string }) => {
      const data = await run((r) => new EHallPortalClient(r).tasks(pickEnum(o.kind, EHALL_TASK_KINDS, "任务类型"), ...pageArgs(o)));
      return { data, text: listText(data.items, (t) => `${t.subject}\t${t.node ?? t.status ?? ""}\t${t.author ?? ""}\t${t.time ?? ""}`) };
    });
  h(ehall.command("applications").description("查询我发起的办件").option("--state <state>", "办件状态：active、completed 或 cancelled", "active").option("--page <page>", "页码").option("--page-size <size>", "每页条数"),
    async (o: { state: string; page?: string; pageSize?: string }) => {
      const data = await run((r) => new EHallPortalClient(r).applications(pickEnum(o.state, EHALL_APPLICATION_STATES, "办件状态"), ...pageArgs(o)));
      return { data, text: listText(data.items, (a) => `${a.subject}\t${a.node ?? ""}\t${a.startedAt ?? ""}`) };
    });
  h(ehall.command("link <app-id>").description("返回官方应用入口"), async (appId: string) => {
    const data = serviceLink(appId);
    return { data, text: `应用 ID：${data.appId}\n官方入口：${data.url}` };
  });
  h(ehall.command("grades").description("查询我的成绩").option("--term <term>", "学期 ID"), async (o: { term?: string }) => {
    const data = await run((r) => new GraduateAcademicClient(r).grades(o.term));
    return { data, text: listText(data, (g) => `${g.term ?? "学期未知"}\t${g.courseCode}\t${g.courseName}\t${g.credits ?? "-"}\t${g.score ?? "未公布"}\t${g.passed === null ? "" : g.passed ? "通过" : "未通过"}`) };
  });
  h(ehall.command("exams").description("查询考试与考查安排").option("--term <term>", "学期 ID"), async (o: { term?: string }) => {
    const data = await run((r) => new GraduateAcademicClient(r).exams(o.term));
    return { data, text: listText(data, (e) => `${e.kind === "exam" ? "考试" : "考查"}\t${e.courseCode ?? ""}\t${e.courseName}\t${[e.date, e.startsAt && e.endsAt ? `${e.startsAt}-${e.endsAt}` : e.startsAt].filter(Boolean).join(" ") || "时间未公布"}\t${e.location ?? "地点未公布"}\t${e.seat ?? ""}`) };
  });
  h(ehall.command("graduate-schedule").description("查询研究生课表").option("--term <term>", "学期 ID"), async (o: { term?: string }) => {
    const data = await run((r) => new GraduateAcademicClient(r).schedule(o.term));
    return { data, text: data.courses.length ? [`学期：${data.term.name}`, ...data.courses.map((c) => `${c.courseCode}\t${c.courseName}\t${c.teachers.join("、") || "教师待定"}\t${c.timePlace ?? `星期 ${c.weekday ?? "-"} / 节次 ${c.period ?? "-"}`}\t${c.location ?? ""}`)].join("\n") : `${data.term.name}\n${NONE}` };
  });
  h(ehall.command("plan").description("查询我的培养方案"), async () => {
    const data = await run((r) => new GraduateAcademicClient(r).plan());
    return { data, text: [`${data.name ?? "培养方案"}\t${data.planId}`, ...data.requirements.map((r) => `要求\t${r.category}\t${r.minimumCredits ?? "-"}-${r.maximumCredits ?? "-"} 学分`), ...data.courses.map((c) => `${c.courseCode}\t${c.courseName}\t${c.category ?? ""}\t${c.credits ?? "-"} 学分\t${c.suggestedTerm ?? ""}`)].join("\n") };
  });
  h(ehall.command("terms").description("列出学期"), async () => { const data = await s.terms(); return { data, text: listText(data, (t) => `${t.id}\t${t.name}`) }; });
  h(ehall.command("current-term").description("显示当前学期"), async () => { const data = await s.currentTerm(); return { data, text: `${data.name}\t${data.id}` }; });
  const courseText = (items: { courseCode: string; name: string; className: string; teachers: string[]; campus: string; schedule: string; classId: string }[]) =>
    listText(items, (c) => `${c.courseCode}\t${c.name}（${c.className}）\t${c.teachers.join("、") || "教师待定"}\t${c.campus}\t${c.schedule}\t${c.classId}`);
  h(ehall.command("available [query]").description("查询仍有名额的研究生课程").option("--kind <kind>", "课程范围：plan 或 public", "public").option("--page <page>", "页码").option("--page-size <size>", "每页条数"),
    async (query: string | undefined, o: { kind: string; page?: string; pageSize?: string }) => {
      const data = await s.selection((c) => c.listAvailable(pickEnum(o.kind, COURSE_SELECTION_KINDS, "课程范围"), query, ...pageArgs(o)));
      return { data, text: listText(data.items, (c) => `${c.courseCode}\t${c.name}（${c.className}）\t${c.teachers.join("、") || "教师待定"}\t${c.campus}\t${c.schedule}\t剩余 ${c.remaining}/${c.capacity}\t${c.classId}`) };
    });
  h(ehall.command("selected").description("查询已选研究生课程"), async () => { const data = await s.selection((c) => c.listSelected()); return { data, text: courseText(data) }; });
  h(ehall.command("select <class-id>").description("提交一次研究生选课").option("--kind <kind>", "课程范围：plan 或 public", "public"),
    async (classId: string, o: { kind: string }) => {
      const data = await s.selection((c) => c.select(classId, pickEnum(o.kind, COURSE_SELECTION_KINDS, "课程范围")));
      return { data, text: courseText([data]) };
    });
  h(ehall.command("withdraw <class-id>").description("提交一次研究生退课"), async (classId: string) => {
    const data = await s.selection((c) => c.withdraw(classId));
    return { data, text: `已退课：${data.name}\t${data.classId}` };
  });
  h(ehall.command("schedule").description("读取完整课表").option("--term <term>", "学期 ID"), async (o: { term?: string }) => { const d = await s.schedule(o.term); return { data: d, text: scheduleText(d) }; });
  h(ehall.command("today [date]").description("查询某日课程").option("--term <term>", "学期 ID"), async (date: string | undefined, o: { term?: string }) => { const d = await s.today(date, o.term); return { data: d, text: occurrencesText(d) }; });
  h(ehall.command("week [date]").description("查询日期所在周的课程").option("--term <term>", "学期 ID"), async (date: string | undefined, o: { term?: string }) => { const d = await s.week(date, o.term); return { data: d, text: occurrencesText(d) }; });
  h(ehall.command("next").description("查询下一节课").option("--term <term>", "学期 ID"), async (o: { term?: string }) => { const d = await s.next(o.term); return { data: d, text: d ? occurrencesText([d]) : NONE }; });
  h(ehall.command("export <path>").description("导出 ICS 课表").option("--term <term>", "学期 ID"), async (path: string, o: { term?: string }) => {
    const d = await s.export(path, o.term);
    return { data: d, text: `已导出 ${d.eventCount} 个日程到 ${d.path}` };
  });
  return ehall;
}

export function registerEHallTools(tool: McpTool, s: EHallServices): void {
  const campusDate = z.string().min(1).describe("Campus-local date: today, tomorrow, or YYYY-MM-DD");
  const optionalTerm = z.string().min(1).optional().describe("Academic term ID; omit to use the current term");
  const paged = { page: z.number().int().min(1).optional(), pageSize: z.number().int().min(1).optional() };
  const run = s.run;

  tool("ehall_classroom_campuses", "查询空闲教室服务的校区代码。", {}, () => run((r) => new ClassroomClient(r).classroomCampuses()));
  tool("ehall_classroom_buildings", "查询指定校区的教学楼代码。", { campus: classroomQuerySchema.shape.campus }, ({ campus }) => run((r) => new ClassroomClient(r).classroomBuildings(campus)));
  tool("ehall_classrooms", "查询指定日期、校区和连续节次内均空闲的教室，返回教学楼、座位数及空闲时间。", classroomQuerySchema.shape,
    (input) => run((r) => new ClassroomClient(r).classrooms({ ...input, date: parseCampusDate(input.date) })));
  tool("ehall_scholarships", "List graduate scholarship offerings.", paged, ({ page, pageSize }) => run((r) => new ScholarshipClient(r).scholarships(page, pageSize)));
  tool("ehall_scholarship", "Read scholarship details and award levels.", { awardId: z.string().min(1) }, ({ awardId }) => run((r) => new ScholarshipClient(r).scholarship(awardId)));
  tool("ehall_scholarship_applications", "Read the current account's scholarship application statuses.", paged, ({ page, pageSize }) => run((r) => new ScholarshipClient(r).scholarshipApplications(page, pageSize)));
  tool("ehall_scholarship_application", "Read an owned scholarship application and its editable content.", { applicationId: z.string().min(1) }, ({ applicationId }) => run((r) => new ScholarshipClient(r).scholarshipApplication(applicationId)));
  tool("ehall_scholarship_form", "Read a scholarship draft template and available batches.", { awardId: z.string().min(1), category: z.enum(["1", "2", "3", "4", "5", "6"]) }, ({ awardId, category }) => run((r) => new ScholarshipClient(r).scholarshipForm(awardId, category)));
  tool("ehall_profile", "Read the signed-in graduate student's papers, awards, patents, books, and supervisor projects.", { kind: z.enum(PROFILE_KINDS).optional().describe("Omit to read all available categories") }, ({ kind }) => run((r) => new EHallProfileClient(r).profile(kind)));
  tool("ehall_profile_fields", "Read current personal-record field requirements, official choices, and edit permissions.", { kind: z.enum(PROFILE_KINDS) }, ({ kind }) => run((r) => new EHallProfileClient(r).profileFields(kind)));
  tool("ehall_services", "Search official NJU EHall service entries.", { query: z.string().optional().describe("Service name keyword") }, ({ query }) => run((r) => new EHallPortalClient(r).services(query)));
  tool("ehall_trip", "Read the current graduate holiday travel registration, contact defaults, and missing fields.", {}, () => run((r, d) => new EHallTripClient(r, d).trip()));
  tool("ehall_tasks", "List EHall todo, done, or initiated tasks without opening forms.", { kind: z.enum(EHALL_TASK_KINDS).default("todo"), ...paged }, ({ kind, page, pageSize }) => run((r) => new EHallPortalClient(r).tasks(kind, page, pageSize)));
  tool("ehall_applications", "List application processes initiated by the signed-in user.", { state: z.enum(EHALL_APPLICATION_STATES).default("active"), ...paged }, ({ state, page, pageSize }) => run((r) => new EHallPortalClient(r).applications(state, page, pageSize)));
  tool("ehall_grades", "List the signed-in graduate student's published grades.", { termId: optionalTerm }, ({ termId }) => run((r) => new GraduateAcademicClient(r).grades(termId)));
  tool("ehall_exams", "List published exam and assessment arrangements.", { termId: optionalTerm }, ({ termId }) => run((r) => new GraduateAcademicClient(r).exams(termId)));
  tool("ehall_graduate_schedule", "List the signed-in graduate student's timetable.", { termId: optionalTerm }, ({ termId }) => run((r) => new GraduateAcademicClient(r).schedule(termId)));
  tool("ehall_plan", "Read the signed-in graduate student's training plan.", {}, () => run((r) => new GraduateAcademicClient(r).plan()));
  tool("ehall_today", "List the signed-in student's courses on one date.", { date: campusDate.optional(), termId: optionalTerm }, ({ date, termId }) => s.today(date, termId));
  tool("ehall_week", "List the signed-in student's courses for the week containing a date.", { date: campusDate.optional(), termId: optionalTerm }, ({ date, termId }) => s.week(date, termId));
  tool("ehall_next", "Get the signed-in student's next scheduled course.", { termId: optionalTerm }, ({ termId }) => s.next(termId));
  tool("ehall_available", "List graduate courses that currently report remaining seats.", {
    kind: z.enum(COURSE_SELECTION_KINDS).default("public").describe("Course scope: program-plan courses or public/cross-department courses"),
    query: z.string().optional().describe("Course code, name, or teacher keyword"),
    page: z.number().int().min(1).optional().describe("One-based result page"),
    pageSize: z.number().int().min(1).optional().describe("Results per page"),
  }, ({ kind, query, page, pageSize }) => s.selection((c) => c.listAvailable(kind, query, page, pageSize)));
  tool("ehall_selected", "List the signed-in student's selected graduate courses.", {}, () => s.selection((c) => c.listSelected()));
  tool("ehall_select", "选择指定研究生课程并回读选课结果。", { classId: z.string().min(1), kind: z.enum(COURSE_SELECTION_KINDS).default("public") }, ({ classId, kind }) => s.selection((c) => c.select(classId, kind)), { destructiveHint: false });
  tool("ehall_withdraw", "退选指定研究生课程并回读结果。", { classId: z.string().min(1) }, ({ classId }) => s.selection((c) => c.withdraw(classId)), { destructiveHint: true });
  tool("ehall_profile_add", "新增本人个人资料并回读；dryRun 预览，attachments 为本地附件路径。", {
    kind: z.enum(PROFILE_KINDS), input: profileInputSchema, attachments: z.array(z.string().min(1)).optional(), dryRun: z.boolean().optional(),
  }, ({ kind, input, attachments, dryRun }) => run((r) => new EHallProfileClient(r).addProfile(kind, input, attachments, dryRun)), { destructiveHint: false });
  tool("ehall_profile_update", "更新本人一条已有个人资料（保留其余记录并回读核对）；dryRun 仅预览。", {
    kind: z.enum(PROFILE_KINDS), id: z.string().min(1), input: profileInputSchema, attachments: z.array(z.string().min(1)).optional(), dryRun: z.boolean().optional(),
  }, ({ kind, id, input, attachments, dryRun }) => run((r) => new EHallProfileClient(r).updateProfile(kind, id, input, attachments, dryRun)), { destructiveHint: true });
  tool("ehall_profile_remove", "删除本人指定个人资料并回读。", { kind: z.enum(PROFILE_KINDS), id: z.string().min(1) }, ({ kind, id }) => run((r) => new EHallProfileClient(r).removeProfile(kind, id)), { destructiveHint: true });
  tool("ehall_scholarship_save", "保存本人奖学金草稿并回读；dryRun 预览，输入中的附件使用本地路径。", { input: scholarshipDraftSchema, dryRun: z.boolean().optional() },
    ({ input, dryRun }) => run((r) => new ScholarshipClient(r).saveScholarshipDraft(input, dryRun)), { destructiveHint: true });
  tool("ehall_scholarship_submit", "预览本人奖学金申请及官网链接；向用户展示并询问是否提交，收到明确同意后设置 confirmed=true 提交草稿并回读。", scholarshipSubmitSchema.shape,
    ({ applicationId, confirmed }) => run((r) => new ScholarshipClient(r).submitScholarship(applicationId, confirmed)), { destructiveHint: true });
  tool("ehall_scholarship_withdraw", "预览或撤回可撤回的本人奖学金申请；收到明确同意后设置 confirmed=true。", scholarshipSubmitSchema.shape,
    ({ applicationId, confirmed }) => run((r) => new ScholarshipClient(r).withdrawScholarship(applicationId, confirmed)), { destructiveHint: true });
  tool("ehall_scholarship_delete", "预览或删除本人未提交的奖学金草稿；删除不可恢复，收到明确同意后设置 confirmed=true。", scholarshipSubmitSchema.shape,
    ({ applicationId, confirmed }) => run((r) => new ScholarshipClient(r).deleteScholarship(applicationId, confirmed)), { destructiveHint: true });
  tool("ehall_eval_list", "查询当前开放的研究生网上评教课程列表及完成状态。", {}, () => run((r) => new EvaluationClient(r).evaluations()));
  tool("ehall_eval_history", "查询本人历年网上评教提交记录。", { termId: optionalTerm, ...paged }, ({ termId, page, pageSize }) => run((r) => new EvaluationClient(r).evaluationHistory(termId, page, pageSize)));
  tool("ehall_eval_show", "读取指定评教问卷结构、选项分值及已有填写内容。", {
    questionnaireId: z.string().min(1), termId: z.string().min(1),
    classId: z.string().min(1).optional(), batchId: z.string().min(1).optional(), teacherId: z.string().min(1).optional(),
  }, (a) => run((r) => new EvaluationClient(r).evaluationForm(defined(a))));
  tool("ehall_eval_save", "暂存课程评教草稿并回读；支持 preset（highest/second-highest）与逐题覆盖，dryRun 仅预览。", { ...evaluationWriteSchema.shape, dryRun: z.boolean().optional() },
    ({ dryRun, ...input }) => run((r) => new EvaluationClient(r).saveEvaluation(input, dryRun)), { destructiveHint: false });
  tool("ehall_eval_submit", "预览或正式提交课程评教；向用户展示打分预览后设置 confirmed=true 提交并回读。", { ...evaluationWriteSchema.shape, confirmed: z.boolean().default(false) },
    ({ confirmed, ...input }) => run((r) => new EvaluationClient(r).submitEvaluation(input, confirmed)), { destructiveHint: true });
  tool("ehall_honor_list", "查询当前开放的个人研究生荣誉称号。", paged, ({ page, pageSize }) => run((r) => new HonorClient(r).honors(page, pageSize)));
  tool("ehall_honor_form", "读取个人荣誉称号申报模板、默认联系方式与字数限制。", { honorId: z.string().min(1) }, ({ honorId }) => run((r) => new HonorClient(r).honorForm(honorId)));
  tool("ehall_honor_applications", "查询本人研究生荣誉称号申请列表与审核状态。", paged, ({ page, pageSize }) => run((r) => new HonorClient(r).honorApplications(page, pageSize)));
  tool("ehall_honor_application", "读取本人指定荣誉称号申请详情、审核意见、流转路径与附件。", { applicationId: z.string().min(1) }, ({ applicationId }) => run((r) => new HonorClient(r).honorApplication(applicationId)));
  tool("ehall_honor_save", "校验资格并保存本人个人荣誉称号草稿并回读；dryRun 仅预览。", { input: honorDraftSchema, dryRun: z.boolean().optional() },
    ({ input, dryRun }) => run((r) => new HonorClient(r).saveHonorDraft(input, dryRun)), { destructiveHint: true });
  tool("ehall_honor_submit", "预览本人荣誉称号申请及官网链接；向用户展示并确认后设置 confirmed=true 提交草稿并回读。", honorActionSchema.shape,
    ({ applicationId, confirmed }) => run((r) => new HonorClient(r).submitHonor(applicationId, confirmed)), { destructiveHint: true });
  tool("ehall_honor_withdraw", "预览或撤回可撤回的本人荣誉称号申请；收到明确同意后设置 confirmed=true。", honorActionSchema.shape,
    ({ applicationId, confirmed }) => run((r) => new HonorClient(r).withdrawHonor(applicationId, confirmed)), { destructiveHint: true });
  tool("ehall_honor_delete", "预览或删除本人未提交的荣誉称号草稿；删除不可恢复，收到明确同意后设置 confirmed=true。", honorActionSchema.shape,
    ({ applicationId, confirmed }) => run((r) => new HonorClient(r).deleteHonor(applicationId, confirmed)), { destructiveHint: true });
  tool("ehall_trip_submit", "提交本人假期行程登记并回读；dryRun 预览。", { input: tripInputSchema, dryRun: z.boolean().optional() },
    ({ input, dryRun }) => run((r, d) => new EHallTripClient(r, d).submitTrip(input, dryRun)), { destructiveHint: true });
  tool("ehall_trip_withdraw", "预览或撤回当前已提交的假期行程登记；收到明确同意后设置 confirmed=true。", { confirmed: z.boolean().default(false) },
    ({ confirmed }) => run((r, d) => new EHallTripClient(r, d).withdrawTrip(confirmed)), { destructiveHint: true });
  tool("ehall_export", "将指定学期课表保存为 ICS，覆盖本地输出文件。", { output: z.string().min(1), termId: optionalTerm }, ({ output, termId }) => s.export(output, termId), { destructiveHint: true });
  tool("ehall_terms", "列出可用学期。", {}, () => s.terms());
  tool("ehall_current_term", "查询当前学期。", {}, () => s.currentTerm());
  tool("ehall_schedule", "查询指定或当前学期的完整课表。", { termId: optionalTerm }, ({ termId }) => s.schedule(termId));
  tool("ehall_link", "返回指定办事大厅应用的官方入口。", { appId: z.string().min(1) }, async ({ appId }) => serviceLink(appId));
}

function scheduleText(s: CourseSchedule): string {
  if (!s.courses.length) return `${s.term.name}\n${NONE}`;
  const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
  const courses = s.courses.flatMap((c) => {
    const teachers = c.teachers.join("、") || "教师待定";
    if (!c.arrangements.length) return [`${c.name}\t${teachers}\t无固定排课`];
    return c.arrangements.map((a) => `${c.name}\t${teachers}\t周${weekdays[a.weekday - 1]!} ${a.startTime}-${a.endTime}\t第 ${a.weeks.join(",")} 周\t${[a.campus, a.location].filter(Boolean).join(" ") || "地点待定"}`);
  });
  return [`学期：${s.term.name}`, ...courses].join("\n");
}
const occurrencesText = (o: CourseOccurrence[]) => listText(o, (c) => `${c.date} ${c.startTime}-${c.endTime}\t${c.name}\t${c.location ?? "地点待定"}`);
