import type { Command } from "commander";
import { z } from "zod";
import { handle, type CommandRuntime } from "../../../src/core/command.js";
import { AppError } from "../../../src/core/errors.js";
import { defined, requiredText } from "../../../src/core/guards.js";
import { optionalPositiveInteger } from "../../../src/core/options.js";
import type { McpTool } from "../../../src/mcp/tools.js";
import type { JobClient } from "./client.js";

type ListOpts = { page?: string; size?: string };
const pageArgs = (o: ListOpts) => defined({ page: optionalPositiveInteger(o.page, "--page"), size: optionalPositiveInteger(o.size, "--size") });
const json = (data: unknown) => ({ data, text: JSON.stringify(data, null, 2) });

export function registerJobCommands(program: Command, client: JobClient, runtime: CommandRuntime): Command {
  const job = program.command("job").description("南大就业信息网岗位、招聘简章、宣讲会、双选会与公告");
  const h = (cmd: Command, fn: (...a: any[]) => Promise<{ data: unknown; text: string }>) => handle(cmd, runtime, fn);
  const paged = (c: Command) => c.option("--page <page>", "页码").option("--size <size>", "每页条数");

  h(job.command("positions [query]").description("检索招聘职位，支持地点、学历与全职/实习筛选")
    .option("--location <city>", "工作地点关键词").option("--education <level>", "学历要求，如 硕士、博士、本科")
    .option("--full-time", "仅全职岗位").option("--intern", "仅实习岗位").option("--page <page>", "页码，从 1 开始").option("--size <size>", "每页条数"),
    async (query: string | undefined, o: ListOpts & { location?: string; education?: string; fullTime?: boolean; intern?: boolean }) => {
      if (o.fullTime && o.intern) throw new AppError("INVALID_INPUT", "--full-time 与 --intern 不能同时指定");
      const data = await client.positions(defined({ ...pageArgs(o), query, location: o.location, education: o.education,
        fullTime: o.fullTime ? true : o.intern ? false : undefined }));
      return { data, text: data.items.map((i) => `${i.company} | ${i.theme} | 截止:${i.deadline ?? "-"} | 职位:${i.positions.map((p) => `${p.name}(${p.salary ?? "-"})`).join("、")}`).join("\n") || "未找到匹配岗位" };
    });
  h(paged(job.command("recruitments [query]").description("检索招聘简章列表")), async (query: string | undefined, o: ListOpts) => {
    const d = await client.recruitments(defined({ ...pageArgs(o), query }));
    return { data: d, text: d.items.map((i) => `${i.id} | ${i.company} | ${i.theme} | 截止:${i.deadline ?? "-"}`).join("\n") || "未找到招聘简章" };
  });
  h(job.command("recruitment <id>").description("查看指定招聘简章与岗位详情"), async (id: string) => json(await client.recruitment(requiredText(id, "招聘简章 ID"))));
  h(paged(job.command("talks [query]").description("查询校园宣讲会安排")), async (query: string | undefined, o: ListOpts) => {
    const d = await client.talks(defined({ ...pageArgs(o), query }));
    return { data: d, text: d.items.map((i) => `${i.id} | ${i.startAt ?? "-"} | ${i.campus ?? "-"} ${i.venue ?? ""} | ${i.theme}`).join("\n") || "暂无宣讲会" };
  });
  h(job.command("talk <id>").description("查看指定宣讲会详情"), async (id: string) => json(await client.talk(requiredText(id, "宣讲会 ID"))));
  h(paged(job.command("fairs [query]").description("查询双选会列表")), async (query: string | undefined, o: ListOpts) => {
    const d = await client.fairs(defined({ ...pageArgs(o), query }));
    return { data: d, text: d.items.map((i) => `${i.id} | ${i.title} | ${i.startAt ?? "-"}`).join("\n") || "暂无双选会" };
  });
  h(paged(job.command("notices [query]").description("查询就业中心通知公告")), async (query: string | undefined, o: ListOpts) => {
    const d = await client.notices(defined({ ...pageArgs(o), query }));
    return { data: d, text: d.items.map((i) => `${i.id} | ${i.publishedAt ?? "-"} | ${i.title}`).join("\n") || "暂无通知公告" };
  });
  h(job.command("notice <id>").description("读取指定就业通知正文"), async (id: string) => json(await client.notice(requiredText(id, "公告 ID"))));
  h(job.command("calendar").description("查询指定年月的就业日历活动").option("--year <year>", "年份，默认今年").option("--month <month>", "月份 1-12，默认本月"),
    async (o: { year?: string; month?: string }) => {
      const now = new Date(), year = optionalPositiveInteger(o.year, "--year") ?? now.getFullYear(), month = optionalPositiveInteger(o.month, "--month") ?? (now.getMonth() + 1);
      if (month < 1 || month > 12) throw new AppError("INVALID_INPUT", "--month 须在 1 至 12 之间");
      const d = await client.calendar(year, month);
      return { data: d, text: d.events.map((e) => `${e.startAt ?? e.date} | ${e.campus ?? "-"} ${e.venue ?? ""} | ${e.title}`).join("\n") || `${year}-${month} 暂无就业日历活动` };
    });
  return job;
}

export function registerJobTools(tool: McpTool, client: JobClient): void {
  const paged = { query: z.string().optional().describe("Keyword"), page: z.number().int().positive().optional(), size: z.number().int().positive().optional() };
  tool("job_positions", "检索南大就业网招聘岗位，支持关键词、地点、学历与全职/实习筛选。", {
    ...paged, location: z.string().optional(), education: z.string().optional(), fullTime: z.boolean().optional(),
  }, (a) => client.positions(defined(a)));
  tool("job_recruitments", "检索南大就业网招聘简章列表。", paged, (a) => client.recruitments(defined(a)));
  tool("job_recruitment", "查看指定招聘简章与详细职位要求。", { id: z.string().min(1) }, ({ id }) => client.recruitment(id));
  tool("job_talks", "查询南大校园宣讲会安排。", paged, (a) => client.talks(defined(a)));
  tool("job_talk", "查看指定宣讲会时间、校区与场地详情。", { id: z.string().min(1) }, ({ id }) => client.talk(id));
  tool("job_fairs", "查询南大双选会列表。", paged, (a) => client.fairs(defined(a)));
  tool("job_notices", "查询南大就业指导中心通知公告列表。", paged, (a) => client.notices(defined(a)));
  tool("job_notice", "读取指定就业通知公告正文。", { id: z.string().min(1) }, ({ id }) => client.notice(id));
  tool("job_calendar", "查询指定年月的南大就业日历活动。", { year: z.number().int().min(2000).max(2100).optional(), month: z.number().int().min(1).max(12).optional() },
    ({ year, month }) => { const now = new Date(); return client.calendar(year ?? now.getFullYear(), month ?? (now.getMonth() + 1)); });
}
