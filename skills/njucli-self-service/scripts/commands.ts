import { Option, type Command } from "commander";
import { z } from "zod";
import { handle, type CommandRuntime } from "../../../src/core/command.js";
import { AppError } from "../../../src/core/errors.js";
import type { McpTool } from "../../../src/mcp/tools.js";
import { DELIVERIES, ORDER_STATES, type Delivery, type OrderState, type SelfServiceServices } from "./client.js";

type ReqOpts = { delivery: Delivery; copies: string; email?: string };
function copies(o: ReqOpts): number {
  const count = Number(o.copies);
  if (!Number.isSafeInteger(count) || count < 1) throw new AppError("INVALID_INPUT", "份数须为正整数");
  if (o.delivery === "electronic" && count !== 1) throw new AppError("INVALID_INPUT", "电子文件每次申请一份");
  if (o.delivery === "paper" && o.email) throw new AppError("INVALID_INPUT", "邮箱参数适用于电子文件");
  return count;
}
const reqOpts = (c: Command) => c.addOption(new Option("--delivery <type>", "领取方式").choices(DELIVERIES).default("electronic")).option("--copies <number>", "申请份数，电子文件为一份", "1");
const json = (data: unknown) => ({ data, text: JSON.stringify(data, null, 2) });

export function registerSelfServiceCommands(program: Command, service: SelfServiceServices, runtime: CommandRuntime): Command {
  const group = program.command("self-service").description("证明申请、电子文件领取与云打印查询");
  const h = (cmd: Command, fn: (...a: any[]) => Promise<{ data: unknown; text: string }>) => handle(cmd, runtime, fn);

  h(group.command("profile").description("查询当前身份、默认收件邮箱与领取渠道"), async () => json(await service((c) => c.profile())));
  h(group.command("items [query]").description("查询当前账号可用的证明项目").option("--parent <item-id>", "展开指定分类"),
    async (query: string | undefined, o: { parent?: string }) => {
      const data = await service((c) => c.items(query, o.parent));
      return { data, text: data.items.map((i) => `${i.id}\t${i.name}\t领取类型 ${i.pickupType}${i.hasChildren ? "（分类）" : ""}`).join("\n") };
    });
  h(group.command("show <item-id>").description("查询项目条件与官方办理入口"), async (id: string) => json(await service((c) => c.show(id))));
  h(reqOpts(group.command("quote <item-id>").description("查询费用与剩余额度")), async (id: string, o: ReqOpts) => json(await service((c) => c.quote(id, o.delivery, copies(o)))));
  h(reqOpts(group.command("create <item-id>").description("申请免费证明；电子文件默认发送到绑定邮箱")).option("--email <address>", "按平台规则指定收件邮箱"),
    async (id: string, o: ReqOpts) => {
      const data = await service((c) => c.create(id, o.delivery, copies(o), o.email));
      return { data, text: data.emailSent ? `申请 ${data.order.orderId} 已创建，平台已确认邮件发往 ${data.email}。需要将邮件附件下载到本地时，请通过 mail 查询与下载。` : `申请 ${data.order.orderId} 已创建；取件码 ${data.order.takeCode}，有效期 ${data.order.expireTime}。` };
    });
  h(group.command("orders").description("查询本人的申请记录").addOption(new Option("--state <state>", "记录分类").choices(ORDER_STATES).default("completed")),
    async (o: { state: OrderState }) => json(await service((c) => c.orders(o.state))));
  h(group.command("order <order-id>").description("查询本人申请的状态与取件信息"), async (id: string) => json(await service((c) => c.order(id))));
  h(group.command("send <order-id>").description("将已有电子申请发送到绑定邮箱").option("--email <address>", "按平台规则指定收件邮箱"),
    async (id: string, o: { email?: string }) => { const d = await service((c) => c.send(id, o.email)); return { data: d, text: `平台已确认邮件发往 ${d.email}；申请号 ${d.orderId}。` }; });
  h(group.command("terminals").description("查询自助打印机位置与联网状态"), async () => json(await service((c) => c.terminals())));
  h(group.command("cancel <order-id>").description("撤销本人未完成的免费申请"), async (id: string) => json(await service((c) => c.cancel(id))));
  h(group.command("cloud").description("查询云打印规则与本人待打印文件"), async () => json(await service((c) => c.cloud())));
  h(group.command("cloud-upload <path>").description("上传一个文件至本人云打印队列并回读").requiredOption("--terminal <code>", "真实打印终端编号，来自 terminals"),
    async (p: string, o: { terminal: string }) => json(await service((c) => c.cloudUpload(p, o.terminal))));
  h(group.command("cloud-delete <order-id>").description("删除本人待打印文件并回读").requiredOption("--terminal <code>", "真实打印终端编号"),
    async (oid: string, o: { terminal: string }) => json(await service((c) => c.cloudDelete(oid, o.terminal))));
  return group;
}

export function registerSelfServiceTools(tool: McpTool, service: SelfServiceServices): void {
  tool("self_service_profile", "查询自助服务身份、默认邮箱与领取渠道。", {}, () => service((c) => c.profile()));
  tool("self_service_items", "查询当前账号可申请的证明文件项目。", { query: z.string().optional(), parent: z.string().min(1).optional() }, ({ query, parent }) => service((c) => c.items(query, parent)));
  tool("self_service_show", "查询自助服务项目的条件与官方入口。", { id: z.string().min(1) }, ({ id }) => service((c) => c.show(id)));
  tool("self_service_quote", "查询指定份数证明的费用与剩余额度。", { id: z.string().min(1), delivery: z.enum(DELIVERIES).default("electronic"), copies: z.number().int().positive().default(1) }, ({ id, delivery, copies }) => service((c) => c.quote(id, delivery, copies)));
  tool("self_service_orders", "查询本人的自助服务申请记录。", { state: z.enum(ORDER_STATES).default("completed") }, ({ state }) => service((c) => c.orders(state)));
  tool("self_service_order", "查询本人申请的状态与取件信息。", { id: z.string().min(1) }, ({ id }) => service((c) => c.order(id)));
  tool("self_service_terminals", "查询自助打印机位置与联网状态。", {}, () => service((c) => c.terminals()));
  tool("self_service_cloud", "查询云打印规则与本人待打印文件。", {}, () => service((c) => c.cloud()));
  tool("self_service_create", "申请免费证明并回读；电子文件默认发送到绑定邮箱。", { id: z.string().min(1), delivery: z.enum(DELIVERIES).default("electronic"), copies: z.number().int().positive().default(1), email: z.email().optional() },
    ({ id, delivery, copies, email }) => service((c) => c.create(id, delivery, copies, email)), { destructiveHint: false });
  tool("self_service_send", "将本人已有电子申请发送到绑定或指定邮箱，核对平台发送结果。", { id: z.string().min(1), email: z.email().optional() }, ({ id, email }) => service((c) => c.send(id, email)), { destructiveHint: false });
  tool("self_service_cancel", "撤销本人未完成的免费申请并回读。", { id: z.string().min(1) }, ({ id }) => service((c) => c.cancel(id)), { destructiveHint: true });
  tool("self_service_cloud_upload", "上传一个本地文件至本人云打印队列并回读；不执行现场打印。", { path: z.string().min(1), terminalCode: z.string().min(1) }, ({ path, terminalCode }) => service((c) => c.cloudUpload(path, terminalCode)), { destructiveHint: false });
  tool("self_service_cloud_delete", "删除本人待打印列表中的一个文件并回读。", { orderId: z.string().min(1), terminalCode: z.string().min(1) }, ({ orderId, terminalCode }) => service((c) => c.cloudDelete(orderId, terminalCode)), { destructiveHint: true });
}
