import type { Command } from "commander";
import { z } from "zod";
import { handle, type CommandRuntime } from "../../../src/core/command.js";
import { parseCampusDate } from "../../../src/core/dates.js";
import type { McpTool } from "../../../src/mcp/tools.js";
import type { HospitalServices } from "./hospital.js";

const text = z.string().trim().min(1).refine((v) => !v.includes("^"), "参数不能包含 ^ 分隔符");
const positive = z.coerce.number().int().positive(), pageSize = z.coerce.number().int().min(1).max(100);
const json = (data: unknown) => ({ data, text: JSON.stringify(data, null, 2) });

export function registerHospitalCommands(program: Command, service: HospitalServices, runtime: CommandRuntime): Command {
  const group = program.command("hospital").description("校医院预约、体检报告与大学生医保");
  const h = (cmd: Command, fn: (...a: any[]) => Promise<{ data: unknown; text: string }>) => handle(cmd, runtime, fn);

  h(group.command("kinds").description("读取医院开放的预约类别及 ID"), async () => json(await service((c) => c.kinds())));
  h(group.command("projects").description("读取预约项目及本人预约状态").option("--kind <id>", "kinds 返回的类别 ID", "2"),
    async (o: { kind: string }) => json(await service((c) => c.projects(positive.parse(o.kind)))));
  h(group.command("campuses <project-id>").description("读取项目可预约校区"), async (id: string) => json(await service((c) => c.campuses(text.parse(id)))));
  h(group.command("dates <project-id> <campus>").description("读取可预约日期及余量"), async (id: string, campus: string) => json(await service((c) => c.dates(text.parse(id), text.parse(campus)))));
  h(group.command("slots <project-id> <campus> <date>").description("读取指定日期的预约时段及余量"), async (id: string, campus: string, date: string) =>
    json(await service((c) => c.slots(text.parse(id), text.parse(campus), parseCampusDate(date)))));
  h(group.command("book <project-id>").description("预约指定医院项目并回读确认").option("--kind <id>", "项目所属预约类别 ID", "2")
    .requiredOption("--campus <name>", "campuses 返回的校区名称").requiredOption("--date <date>", "dates 返回的日期").requiredOption("--slot <time>", "slots 返回的时段"),
    async (id: string, o: { kind: string; campus: string; date: string; slot: string }) =>
      json(await service((c) => c.book(positive.parse(o.kind), text.parse(id), text.parse(o.campus), parseCampusDate(o.date), text.parse(o.slot)))));
  h(group.command("cancel <booking-id>").description("取消本人医院预约并回读确认").option("--kind <id>", "项目所属预约类别 ID", "2"),
    async (id: string, o: { kind: string }) => json(await service((c) => c.cancel(positive.parse(o.kind), text.parse(id)))));
  h(group.command("reports").description("查询本人体检报告列表").option("--page <page>", "页码", "1").option("--size <size>", "每页条数，最多100", "20"),
    async (o: { page: string; size: string }) => json(await service((c) => c.reports(positive.parse(o.page), pageSize.parse(o.size)))));
  h(group.command("report-download <report-id> <output>").description("下载本人体检报告原 PDF，同名文件覆盖"),
    async (id: string, p: string) => json(await service((c) => c.downloadReport(text.parse(id), text.parse(p)))));
  h(group.command("hepatitis-reports").description("查询本人乙肝检验结果与医生建议"), async () => json(await service((c) => c.hepatitisReports())));
  h(group.command("insurance-info").description("查询本人校医院医保资料"), async () => json(await service((c) => c.insuranceInfo())));
  h(group.command("insurance-fields").description("读取医保资料的户籍性质与证件类型选项"), async () => json(await service((c) => c.insuranceFields())));
  h(group.command("insurance-records").description("查询本人医保参保、缴费与生效状态").option("--page <page>", "页码", "1").option("--size <size>", "每页条数，最多100", "20"),
    async (o: { page: string; size: string }) => json(await service((c) => c.insuranceRecords(positive.parse(o.page), pageSize.parse(o.size)))));
  h(group.command("insurance-opening").description("查询当前医保参保年度和开放说明"), async () => json(await service((c) => c.insuranceOpening())));
  return group;
}

export function registerHospitalTools(tool: McpTool, service: HospitalServices): void {
  const kind = z.number().int().positive().default(2), page = z.number().int().positive().default(1), size = z.number().int().min(1).max(100).default(20);
  tool("hospital_kinds", "读取医院开放的预约类别。", {}, () => service((c) => c.kinds()));
  tool("hospital_projects", "读取医院项目及本人预约状态。", { kind }, (a) => service((c) => c.projects(a.kind)));
  tool("hospital_campuses", "读取指定医院项目的可预约校区。", { projectId: text }, (a) => service((c) => c.campuses(a.projectId)));
  tool("hospital_dates", "读取医院项目的可预约日期及余量。", { projectId: text, campus: text }, (a) => service((c) => c.dates(a.projectId, a.campus)));
  tool("hospital_slots", "读取医院项目某日的预约时段及余量。", { projectId: text, campus: text, date: text }, (a) => service((c) => c.slots(a.projectId, a.campus, parseCampusDate(a.date))));
  tool("hospital_book", "预约用户指定的医院项目与时段并回读确认。", { kind, projectId: text, campus: text, date: text, slot: text },
    (a) => service((c) => c.book(a.kind, a.projectId, a.campus, parseCampusDate(a.date), a.slot)), { destructiveHint: false });
  tool("hospital_cancel", "取消本人指定的医院预约并回读。", { kind, bookingId: text }, (a) => service((c) => c.cancel(a.kind, a.bookingId)), { destructiveHint: true });
  tool("hospital_reports", "查询本人体检报告列表。", { page, size }, (a) => service((c) => c.reports(a.page, a.size)));
  tool("hospital_report_download", "下载本人体检报告原 PDF，同名文件覆盖。", { id: text, output: text }, (a) => service((c) => c.downloadReport(a.id, a.output)), { destructiveHint: true });
  tool("hospital_hepatitis_reports", "查询本人乙肝检验结果及医生建议。", {}, () => service((c) => c.hepatitisReports()));
  tool("hospital_insurance_info", "查询本人校医院医保资料。", {}, () => service((c) => c.insuranceInfo()));
  tool("hospital_insurance_fields", "读取医保资料户籍性质和证件类型选项。", {}, () => service((c) => c.insuranceFields()));
  tool("hospital_insurance_records", "查询本人医保参保、缴费与生效状态。", { page, size }, (a) => service((c) => c.insuranceRecords(a.page, a.size)));
  tool("hospital_insurance_opening", "读取当前医保参保年度及开放说明。", {}, () => service((c) => c.insuranceOpening()));
}
