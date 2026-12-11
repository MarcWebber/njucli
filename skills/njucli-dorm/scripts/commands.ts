import type { Command } from "commander";
import { z } from "zod";
import { handle, type CommandRuntime } from "../../../src/core/command.js";
import { parseCampusDate } from "../../../src/core/dates.js";
import { AppError } from "../../../src/core/errors.js";
import { requiredText } from "../../../src/core/guards.js";
import type { McpTool } from "../../../src/mcp/tools.js";
import type { DormClient, DormServices } from "./client.js";

function campusId(input: string): number {
  const id = Number(input);
  if (!Number.isSafeInteger(id) || id <= 0) throw new AppError("INVALID_INPUT", "校区 ID 须为 campuses 返回的正整数");
  return id;
}
function billRange(from?: string, to?: string) {
  const end = parseCampusDate(to), start = new Date(`${end}T00:00:00.000Z`);
  start.setUTCDate(1); start.setUTCMonth(start.getUTCMonth() - 2);
  const begin = from === undefined ? start.toISOString().slice(0, 10) : parseCampusDate(from);
  if (begin > end) throw new AppError("INVALID_INPUT", "开始日期须早于或等于结束日期");
  return { from: begin, to: end };
}
const directory = (data: Array<{ id: string | number; name: string }>) => ({ data, text: data.length ? data.map((r) => `${r.id}\t${r.name}`).join("\n") : "暂无目录记录" });
const bindingText = (r: Awaited<ReturnType<DormClient["bindings"]>>[number]) => `${r.id}\t${r.campus}\t${r.building}\t${r.room}`;

export function registerDormCommands(program: Command, service: DormServices, runtime: CommandRuntime): Command {
  const group = program.command("dorm").description("宿舍电费房间绑定与充值记录");
  const h = (cmd: Command, fn: (...a: any[]) => Promise<{ data: unknown; text: string }>) => handle(cmd, runtime, fn);

  h(group.command("bindings").description("查看当前账号已绑定的电费房间及绑定 ID"), async () => {
    const data = await service((c) => c.bindings());
    return { data, text: data.length ? data.map(bindingText).join("\n") : "当前账号尚未绑定电费房间" };
  });
  h(group.command("bind <campus-id> <building-id> <room-id>").description("绑定电费房间并回读确认").option("--replace <binding-id>", "修改 bindings 返回的现有绑定记录"),
    async (campus: string, building: string, room: string, o: { replace?: string }) => {
      const cid = campusId(campus), bid = requiredText(building, "楼栋 ID"), rid = requiredText(room, "房间 ID"), rep = o.replace === undefined ? undefined : requiredText(o.replace, "绑定 ID");
      const data = await service((c) => c.bind(cid, bid, rid, rep));
      return { data, text: `已绑定：${bindingText(data)}` };
    });
  h(group.command("unbind <binding-id>").description("解除当前账号的电费房间绑定并回读确认"), async (binding: string) => {
    const id = requiredText(binding, "绑定 ID"), data = await service((c) => c.unbind(id));
    return { data, text: `已解除绑定：${data.id}` };
  });
  h(group.command("campuses").description("查询电费系统支持的校区及 ID"), async () => directory(await service((c) => c.campuses())));
  h(group.command("buildings <campus-id>").description("查询校区的宿舍楼栋"), async (campus: string) => directory(await service((c) => c.buildings(campusId(campus)))));
  h(group.command("rooms <campus-id> <building-id>").description("查询楼栋的电费房间目录"), async (campus: string, building: string) =>
    directory(await service((c) => c.rooms(campusId(campus), requiredText(building, "楼栋 ID")))));
  h(group.command("bills").description("查询本人电费充值记录，默认本月及前两个月至今天").option("--from <date>", "开始日期 YYYY-MM-DD").option("--to <date>", "结束日期 YYYY-MM-DD，默认今天"),
    async (o: { from?: string; to?: string }) => {
      const range = billRange(o.from, o.to), bills = await service((c) => c.bills(range.from, range.to));
      return { data: { ...range, bills }, text: bills.length ? bills.map((r) => `${r.paidAt}\t${r.campus}\t${r.building}\t${r.room}\t${r.amount.toFixed(2)} 元\t${r.status}`).join("\n") : `${range.from} 至 ${range.to} 暂无电费充值记录` };
    });
  return group;
}

export function registerDormTools(tool: McpTool, service: DormServices): void {
  const campus = z.number().int().positive().describe("campuses 返回的校区 ID");
  tool("dorm_bindings", "查询当前账号已绑定的电费房间及绑定 ID。", {}, () => service((c) => c.bindings()));
  tool("dorm_campuses", "查询宿舍电费系统支持的校区及 ID。", {}, () => service((c) => c.campuses()));
  tool("dorm_buildings", "查询指定校区的宿舍楼栋。", { campus }, (a) => service((c) => c.buildings(a.campus)));
  tool("dorm_rooms", "查询楼栋的电费房间目录。", { campus, building: z.string().trim().min(1) }, (a) => service((c) => c.rooms(a.campus, a.building)));
  tool("dorm_bills", "查询本人电费充值记录，默认本月及前两个月至今天。", { from: z.string().optional(), to: z.string().optional() },
    async (a) => { const range = billRange(a.from, a.to); return { ...range, bills: await service((c) => c.bills(range.from, range.to)) }; });
  tool("dorm_bind", "绑定本人宿舍电费房间并回读；replace 指定要替换的绑定 ID。", { campus: z.number().int().positive(), building: z.string().trim().min(1), room: z.string().trim().min(1), replace: z.string().trim().min(1).optional() },
    ({ campus: cid, building, room, replace }) => service((c) => c.bind(cid, building, room, replace)), { destructiveHint: true });
  tool("dorm_unbind", "解除本人指定宿舍电费房间绑定并回读。", { binding: z.string().trim().min(1) }, ({ binding }) => service((c) => c.unbind(binding)), { destructiveHint: true });
}
