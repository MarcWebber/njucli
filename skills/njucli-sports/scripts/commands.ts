import type { Command } from "commander";
import { z } from "zod";
import { handle, type CommandRuntime } from "../../../src/core/command.js";
import { optionalNonNegativeInteger, optionalPositiveInteger } from "../../../src/core/options.js";
import type { McpTool } from "../../../src/mcp/tools.js";
import type { SportsBookingSummary, SportsServices, SportsSlotSchedule, SportsVenueSiteSummary } from "./client.js";

const NONE = "无";
const bookingText = (b: SportsBookingSummary) => `${b.reservationDate}\t${b.reservationDetail ?? ""}\t${[b.campus, b.venue, b.site].filter(Boolean).join("/") || "地点未知"}\t${b.status}\t${b.bookingId}`;

export function registerSportsCommands(program: Command, s: SportsServices, runtime: CommandRuntime): Command {
  const sports = program.command("sports").description("体测成绩、体育场馆时段、本人预约与官方办理链接");
  const h = (cmd: Command, fn: (...a: any[]) => Promise<{ data: unknown; text: string }>) => handle(cmd, runtime, fn);
  h(sports.command("fitness-results").description("查询本人历年体测成绩"), async () => {
    const data = await s.fitnessResults();
    return { data, text: JSON.stringify(data, null, 2) };
  });

  h(sports.command("venues").description("列出体育场馆").option("--sport-id <id>", "运动类型 ID"), async (o: { sportId?: string }) => {
    const id = optionalPositiveInteger(o.sportId, "--sport-id");
    const data: SportsVenueSiteSummary[] = await s.run((c) => c.listVenues(id === undefined ? undefined : String(id)));
    return { data, text: data.length ? data.map((v) => `${v.campus}\t${v.venue}\t${v.name}\t${v.sportId === null ? (v.sport ?? "运动未知") : `${v.sport ?? "运动"} (${v.sportId})`}\t${v.siteId}`).join("\n") : NONE };
  });
  h(sports.command("venue <venue-site-id>").description("读取一个场地详情"), async (id: string) => {
    const v = await s.run((c) => c.getVenue(id));
    return { data: v, text: [v.name, `校区：${v.campus}`, `场馆：${v.venue}`, `开放：${v.openStart ?? "未知"}-${v.openEnd ?? "未知"}`, `场地 ID：${v.siteId}`].join("\n") };
  });
  h(sports.command("slots").description("查询场地时段").requiredOption("--venue-site <id>", "场地 ID").requiredOption("--date <date>", "日期，例如 2026-09-07 或 tomorrow"),
    async (o: { venueSite: string; date: string }) => {
      const data: SportsSlotSchedule = await s.run((c) => c.listSlots(o.venueSite, o.date));
      const states = { available: "可预约", unavailable: "不可预约", unpaid: "待支付", occupied: "已占用" } as const;
      return { data, text: data.slots.length ? data.slots.map((sl) => [
        `${data.date} ${sl.startAt}-${sl.endAt}\t剩余 ${sl.spaces.filter((sp) => sp.state === "available").length}/${sl.spaces.length}`,
        ...sl.spaces.map((sp) => `  ${sp.name}\t${states[sp.state]}`),
      ].join("\n")).join("\n") : NONE };
    });
  h(sports.command("reserve-link").description("生成官方预约链接").requiredOption("--venue-site <id>", "场地 ID").requiredOption("--date <date>", "日期，例如 2026-09-07 或 tomorrow"),
    async (o: { venueSite: string; date: string }) => {
      const data = await s.reservationLink(o.venueSite, o.date);
      return { data, text: [`预约日期：${data.date}（需在页面选择）`, `场地 ID：${data.venueSiteId}`, `继续预约：${data.url}`].join("\n") };
    });
  h(sports.command("bookings").description("查询我的体育预约").option("--page <page>", "页码").option("--size <size>", "每页条数"),
    async (o: { page?: string; size?: string }) => {
      const data = await s.bookings(optionalNonNegativeInteger(o.page, "--page"), optionalPositiveInteger(o.size, "--size"));
      return { data, text: data.length ? data.map(bookingText).join("\n") : NONE };
    });
  h(sports.command("cancel-link <booking-id>").description("返回官方预约记录页，继续取消指定订单（不执行取消）"), async (id: string) => {
    const data = await s.cancellationLink(id);
    return { data, text: `请在官方预约记录页找到订单 ${data.bookingId}，按页面规则取消：${data.url}\n尚未取消订单。` };
  });
  h(sports.command("booking <booking-id>").description("读取一个预约详情"), async (id: string) => {
    const data = await s.run((c) => c.getBooking(id));
    return { data, text: bookingText(data) };
  });
  h(sports.command("finance <trade-no>").description("读取本人预约财务订单和确认状态"), async (tradeNo: string) => {
    const data = await s.run((c) => c.finance(tradeNo));
    return { data, text: JSON.stringify(data, null, 2) };
  });
  return sports;
}

export function registerSportsTools(tool: McpTool, s: SportsServices): void {
  const CAMPUS_DATE = z.string().min(1).describe("Campus-local date: today, tomorrow, or YYYY-MM-DD");
  tool("sports_fitness_results", "查询本人历年体测成绩，保留官网项目名称、单项成绩和总分原文。", {}, () => s.fitnessResults());
  tool("sports_venues", "List NJU sports venues and reservable venue sites.", { sportTypeId: z.string().min(1).optional().describe("Optional numeric sport type ID") },
    ({ sportTypeId }) => s.run((c) => c.listVenues(sportTypeId)));
  tool("sports_slots", "List current availability for one sports venue site and date.", { venueSiteId: z.string().min(1).describe("Venue-site ID returned by sports_venues"), date: CAMPUS_DATE },
    ({ venueSiteId, date }) => s.run((c) => c.listSlots(venueSiteId, date)));
  tool("sports_reserve_link", "Return the official NJU reservation page for a chosen venue and date.", { venueSiteId: z.string().min(1).describe("Venue-site ID returned by sports_venues"), date: CAMPUS_DATE },
    ({ venueSiteId, date }) => s.reservationLink(venueSiteId, date));
  tool("sports_venue", "读取指定体育场地详情。", { venueSiteId: z.string().min(1) }, ({ venueSiteId }) => s.run((c) => c.getVenue(venueSiteId)));
  tool("sports_bookings", "分页查询本人体育预约，页码从 0 开始。", { page: z.number().int().nonnegative().optional(), size: z.number().int().positive().optional() },
    ({ page, size }) => s.bookings(page, size));
  tool("sports_booking", "读取指定体育预约详情。", { bookingId: z.string().min(1) }, ({ bookingId }) => s.run((c) => c.getBooking(bookingId)));
  tool("sports_cancel_link", "返回官方预约记录页，在官网取消指定预约。", { bookingId: z.string().min(1) }, ({ bookingId }) => s.cancellationLink(bookingId));
  tool("sports_finance", "读取本人预约财务订单和确认状态。", { tradeNo: z.string().min(1) }, ({ tradeNo }) => s.run((c) => c.finance(tradeNo)));
}
