import type { Command } from "commander";
import { z } from "zod";
import { addFormatOption, runCommand, type CommandRuntime, type FormatOptions } from "../../../src/core/command.js";
import { parseCampusDate } from "../../../src/core/dates.js";
import { optionalPositiveInteger } from "../../../src/core/options.js";
import type { McpTool } from "../../../src/mcp/tools.js";
import type { EHallServices } from "../../njucli-ehall/scripts/services.js";
import type { LibraryServices } from "../../njucli-library/scripts/client.js";
import type { SportsServices } from "../../njucli-sports/scripts/client.js";
import { CampusClient } from "./client.js";

export type CampusServices = ReturnType<typeof createCampusServices>;

export function createCampusServices(services: { ehall: EHallServices; library: LibraryServices; sports: SportsServices }) {
  const client = new CampusClient(fetch);
  return {
    sources: client.sources.bind(client),
    mirrors: client.mirrors.bind(client),
    canteens: client.canteens.bind(client),
    articles: client.articles.bind(client),
    article: client.article.bind(client),
    today: async (date?: string) => {
      const targetDate = parseCampusDate(date);
      const course = await services.ehall.today(targetDate);
      const library = await services.library.loans();
      const bookings = await services.sports.bookings(0, 20);
      return { date: targetDate, course, library, sports: bookings.filter((b) => b.reservationDate === targetDate) };
    },
  };
}

export function registerCampusCommands(program: Command, service: CampusServices, runtime: CommandRuntime): Command {
  const campus = program.command("campus").description("查询校园信息与日程汇总");
  addFormatOption(campus.command("mirrors [query]").description("按名称查找 NJU Mirror 镜像地址与使用帮助"))
    .action((query: string | undefined, options: FormatOptions) => runCommand(runtime, options, async () => {
      const data = await service.mirrors(query);
      return { data, text: [...data.items.map(i => [i.name, i.status, i.url, i.helpUrl].filter(Boolean).join("\t")), `来源：${data.sourceUrl}`].join("\n") };
    }));
  addFormatOption(campus.command("today [date]").description("汇总指定日期的课程、借阅与体育预约"))
    .action((date: string | undefined, options: FormatOptions) => runCommand(runtime, options, async () => {
      const data = await service.today(date);
      return { data, text: [`日期：${data.date}`, `课程：${data.course.length} 项`, `借阅：${data.library.length} 项`, `体育预约：${data.sports.length} 项`].join("\n") };
    }));
  addFormatOption(campus.command("canteens [query]").description("查询官方学生食堂目录和电话（非实时菜单）"))
    .action((query: string | undefined, options: FormatOptions) => runCommand(runtime, options, async () => {
      const data = await service.canteens(query);
      return { data, text: [...data.items.map(i => `${i.name}\t${i.phone}`), `来源：${data.sourceUrl}`].join("\n") };
    }));
  addFormatOption(campus.command("sources").description("列出支持的信息源与栏目"))
    .action((options: FormatOptions) => runCommand(runtime, options, async () => {
      const data = service.sources();
      return { data, text: data.map(s => `${s.id}\t${s.name}\t${s.sections.map(sec => sec.id).join(", ")}`).join("\n") };
    }));
  addFormatOption(campus.command("articles").description("查询栏目文章")
    .requiredOption("--source <source>", "信息源 ID").requiredOption("--section <section>", "栏目 ID").option("--page <page>", "页码"))
    .action((options: FormatOptions & { source: string; section: string; page?: string }) => runCommand(runtime, options, async () => {
      const data = await service.articles(options.source, options.section, optionalPositiveInteger(options.page, "--page"));
      return { data, text: data.items.length ? data.items.map(a => `${a.publishedOn}\t${a.title}\t${a.articleId}`).join("\n") : "无" };
    }));
  addFormatOption(campus.command("article <article-id>").description("读取一篇文章")
    .requiredOption("--source <source>", "信息源 ID").requiredOption("--section <section>", "栏目 ID"))
    .action((articleId: string, options: FormatOptions & { source: string; section: string }) => runCommand(runtime, options, async () => {
      const data = await service.article(options.source, options.section, articleId);
      const publisher = data.publisher === null ? "" : `\n发布方：${data.publisher}`;
      const attachments = data.attachments.length ? `\n附件：\n${data.attachments.map(i => `- ${i.title}: ${i.url}`).join("\n")}` : "";
      return { data, text: `${data.title}\n发布日期：${data.publishedOn}${publisher}\n${data.content}${attachments}` };
    }));
  return campus;
}

export function registerCampusTools(tool: McpTool, service: CampusServices): void {
  tool("campus_mirrors", "按名称查询 NJU Mirror 开源镜像地址、同步状态与使用帮助。", {
    query: z.string().optional().describe("镜像名称关键词，如 ubuntu、pypi、anaconda；省略列出全部"),
  }, ({ query }) => service.mirrors(query));
  tool("campus_today", "汇总指定日期的课程、借阅与体育预约。", {
    date: z.string().min(1).optional().describe("today、tomorrow 或 YYYY-MM-DD"),
  }, ({ date }) => service.today(date));
  tool("campus_articles", "List announcements from one explicit NJU public source and section.", {
    source: z.string().min(1).describe("Source ID returned by the campus sources command"),
    section: z.string().min(1).describe("Section ID from that source"),
    page: z.number().int().min(1).optional().describe("One-based article page"),
  }, ({ source, section, page }) => service.articles(source, section, page));
  tool("campus_sources", "列出校园信息源与栏目。", {}, async () => service.sources());
  tool("campus_canteens", "查询官方学生食堂目录和电话。", { query: z.string().optional() }, ({ query }) => service.canteens(query));
  tool("campus_article", "读取指定信息源与栏目中的一篇文章。", {
    source: z.string().min(1), section: z.string().min(1), articleId: z.string().min(1),
  }, ({ source, section, articleId }) => service.article(source, section, articleId));
}
