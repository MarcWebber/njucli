import type { Command } from "commander";
import { z } from "zod";
import { handle, type CommandRuntime, type FormatOptions } from "../../../src/core/command.js";
import { AppError } from "../../../src/core/errors.js";
import { optionalNonNegativeInteger, optionalPositiveInteger } from "../../../src/core/options.js";
import type { McpTool } from "../../../src/mcp/tools.js";
import { institutionContactText, positionText, type InstitutionClient, type KnowledgeKind, type KnowledgeRecord, type SearchOptions } from "./client.js";

type QueryOptions = FormatOptions & { institution?: string; kind?: string; limit?: string; offset?: string };
type LiveOptions = FormatOptions & { live?: boolean };

const recordText = (r: KnowledgeRecord) => [
  r.title, r.phone && `电话：${r.phone}`, r.email && `邮箱：${r.email}`,
  r.kind === "teacher" && !r.phone && !r.email && "联系方式：当前资料未收录，请核对官方来源",
  r.office && `办公地点：${r.office}`, [positionText(r), r.department].filter(Boolean).join(" · "),
  r.text && (r.kind === "teacher" ? `研究方向：${r.text}` : r.text), `来源：${r.source.url}`, `采集时间：${r.source.fetchedAt}`,
].filter(Boolean).join("\n");

function searchOptions(o: QueryOptions): SearchOptions {
  const limit = optionalPositiveInteger(o.limit, "--limit") ?? 20;
  if (limit > 100) throw new AppError("INVALID_INPUT", "--limit 最大为 100");
  if (o.kind !== undefined && !["overview", "teacher"].includes(o.kind)) throw new AppError("INVALID_INPUT", "--kind 请选择 overview 或 teacher");
  return { institution: o.institution, kind: o.kind as KnowledgeKind | undefined, limit, offset: optionalNonNegativeInteger(o.offset, "--offset") ?? 0 };
}

export function registerInstitutionCommands(program: Command, service: InstitutionClient, runtime: CommandRuntime): Command {
  const inst = program.command("institution").description("检索学校机构、教师（含联系方式）与后勤电话");
  const h = (cmd: Command, fn: (...a: any[]) => Promise<{ data: unknown; text: string }>) => handle(cmd, runtime, fn);

  h(inst.command("list [query]").description("按名称或分类查询机构目录").option("--live", "读取当前官方目录"), async (query: string | undefined, o: LiveOptions) => {
    const data = await service.list(query, o.live);
    return { data, text: [`${data.mode === "live" ? "官网读取" : "本地快照"}：${data.fetchedAt}`, ...data.items.map((i) => `${i.id}\t${i.name}\t${i.category}\n${i.url ?? "目录未提供官网链接"}`)].join("\n") };
  });
  h(inst.command("show <id>").description("查看学院简介").option("--live", "读取当前官网简介摘录"), async (id: string, o: LiveOptions) => {
    const data = await service.show(id, o.live);
    return { data, text: [data.institution.name, institutionContactText(data.institution), `官网：${data.institution.url ?? "目录未提供"}`, `快照名录条数：${data.teacherCount}`, ...data.records.map(recordText), ...(data.coverage?.notes ?? [])].filter(Boolean).join("\n\n") };
  });
  for (const name of ["teachers", "search"] as const) {
    const cmd = inst.command(name === "teachers" ? "teachers [query]" : "search <query>")
      .description(name === "teachers" ? "按姓名、职称/身份、单位、联系方式或研究方向查询教师" : "检索机构简介与教师联系方式及基础资料")
      .option("--institution <id>", "按机构 ID 或完整名称过滤").option("--limit <count>", "返回条数，1–100", "20").option("--offset <count>", "跳过条数", "0");
    if (name === "search") cmd.option("--kind <kind>", "资料类别：overview、teacher");
    h(cmd, async (query: string | undefined, o: QueryOptions) => {
      const data = await (name === "teachers" ? service.teachers(query, searchOptions(o)) : service.search(query ?? "", searchOptions(o)));
      return { data, text: [`共 ${data.total} 条；本页 ${data.items.length} 条；偏移 ${data.offset}`, `快照时间：${data.generatedAt}`, ...data.items.map((r) => `${r.id}\t${r.institutionName}\n${recordText({ ...r, text: r.excerpt })}`)].join("\n\n") };
    });
  }
  h(inst.command("teacher <id>").description("读取一个教师的基础信息").option("--live", "读取当前官网职称、联系方式和研究方向"), async (id: string, o: LiveOptions) => {
    const data = await service.teacher(id, o.live);
    return { data, text: [data.institution.name, recordText(data.record), !data.record.phone && !data.record.email && institutionContactText(data.institution)].filter(Boolean).join("\n\n") };
  });
  h(inst.command("services [query]").description("查询后勤单位、部门与办公电话").option("--live", "读取当前官方后勤服务表"), async (query: string | undefined, o: LiveOptions) => {
    const data = await service.services(query, o.live);
    return { data, text: [`${data.mode === "live" ? "官网读取" : "本地快照"}：${data.fetchedAt}`, ...data.items.map((i) => `${i.unit}\t${i.department}\t${i.phone}\n来源：${i.source.url}`)].join("\n") };
  });
  h(inst.command("dump").description("导出本地快照 JSON 与按机构组织的 Markdown").requiredOption("--output <directory>", "输出目录，同名文件直接覆盖"),
    async (o: { output: string }) => { const d = await service.dump(o.output); return { data: d, text: `已导出 ${d.files.length} 个文件至 ${d.directory}\n快照时间：${d.generatedAt}` }; });
  return inst;
}

export function registerInstitutionTools(tool: McpTool, service: InstitutionClient): void {
  const query = z.string().optional().describe("姓名、职称/身份、单位、联系方式或研究方向等关键词");
  const institution = z.string().min(1).optional().describe("机构 ID 或完整名称");
  const limit = z.number().int().min(1).max(100).optional(), offset = z.number().int().min(0).optional();
  const live = z.boolean().optional().describe("读取官方来源的当前内容，默认使用本地快照");
  tool("institution_list", "列出学校机构与官网入口。", { query, live }, (a) => service.list(a.query, a.live));
  tool("institution_show", "读取学院简介。", { id: z.string().min(1), live }, (a) => service.show(a.id, a.live));
  tool("institution_teachers", "从本地快照按姓名、职称/身份、单位、联系方式或研究方向检索教师。", { query, institution, limit, offset }, ({ query: q, ...o }) => service.teachers(q, o));
  tool("institution_teacher", "按教师 ID 读取基础信息。", { id: z.string().min(1), live }, (a) => service.teacher(a.id, a.live));
  tool("institution_search", "检索学院与教师基础信息的本地快照。", { query: z.string().min(1), institution, kind: z.enum(["overview", "teacher"]).optional(), limit, offset }, ({ query: q, ...o }) => service.search(q, o));
  tool("institution_services", "查询后勤单位、部门和办公电话。", { query, live }, (a) => service.services(a.query, a.live));
  tool("institution_dump", "导出本地机构与教师资料快照为 JSON 和 Markdown，覆盖指定目录的同名文件。", { output: z.string().min(1) }, ({ output }) => service.dump(output), { destructiveHint: true });
}
