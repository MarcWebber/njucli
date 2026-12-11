import type { Command } from "commander";
import { z } from "zod";
import { handle, type CommandRuntime } from "../../../src/core/command.js";
import { AppError } from "../../../src/core/errors.js";
import { readJsonInput } from "../../../src/core/guards.js";
import type { McpTool } from "../../../src/mcp/tools.js";
import { identityInputSchema, orderIdSchema, orderInputSchema, orderLinks, type ItxiaClient, type ItxiaOrder } from "./client.js";

const linkText = (d: { id: string; url: string; openScript: string; retrieveUrl: string }) => [
  `预约单页面：${d.url}`, "打开方法：在已访问的 itxia.nju.edu.cn 页面按 F12 打开控制台，运行以下代码：", `  ${d.openScript}`,
  `或在 ${d.retrieveUrl} 填写预约时的姓名和手机号找回本单。`,
].join("\n");
const orderText = (d: ItxiaOrder) => [
  `预约单 ${d.id} · ${d.statusText}`, linkText(d), `${d.campusName} · ${d.brandModel} · ${d.os}`, `提交时间：${d.createTime}`,
  ...(d.handler ? [`处理人：${d.handler}`] : []), ...(d.freeTime ? [`空闲时间：${d.freeTime}`] : []),
  `问题描述：${d.description}`, ...d.attachments.map((i) => `附件：${i.fileName}`), `回复记录（${d.replies.length} 条）`,
  ...d.replies.map((r) => [`${r.createTime} · ${r.author}`, r.content, ...r.attachments.map((i) => `附件：${i.fileName}`)].join("\n")),
].join("\n");

export function registerItxiaCommands(program: Command, service: ItxiaClient, runtime: CommandRuntime): Command {
  const itxia = program.command("itxia").description("IT 侠电脑维修预约、打开预约单、进度查询与取消");
  const h = (cmd: Command, fn: (...a: any[]) => Promise<{ data: unknown; text: string }>) => handle(cmd, runtime, fn);

  h(itxia.command("create").description("提交维修预约并回读确认").requiredOption("--input <path>", "预约信息 JSON 文件，字段见 IT 侠 Skill").option("--agree-terms", "已阅读并同意预约须知与服务条款"),
    async (o: { input: string; agreeTerms?: boolean }) => {
      if (!o.agreeTerms) throw new AppError("INVALID_INPUT", "请阅读预约须知与服务条款，同意后使用 --agree-terms 提交");
      const data = await service.create(await readJsonInput(o.input, orderInputSchema, "预约信息文件"));
      return { data, text: `预约已提交并核对\n${orderText(data)}` };
    });
  h(itxia.command("status [id]").description("按编号查询；或用预约时的姓名和手机号找回当前预约").option("--name <name>", "预约时的姓名").option("--phone <phone>", "预约时的手机号"),
    async (id: string | undefined, o: { name?: string; phone?: string }) => {
      let data: ItxiaOrder;
      if (id !== undefined) {
        if (o.name !== undefined || o.phone !== undefined) throw new AppError("INVALID_INPUT", "请在预约单编号与“姓名和手机号”之间二选一，不可同时提供");
        const p = orderIdSchema.safeParse(id);
        if (!p.success) throw new AppError("INVALID_INPUT", "请填写预约单编号");
        data = await service.status(p.data);
      } else {
        const p = identityInputSchema.safeParse(o);
        if (!p.success) throw new AppError("INVALID_INPUT", "请填写预约单编号，或同时提供 --name 和 --phone");
        data = await service.retrieve(p.data);
      }
      return { data, text: orderText(data) };
    });
  h(itxia.command("open <id>").description("输出打开预约单页面的链接与方法（不发起请求）"), async (id: string) => {
    const p = orderIdSchema.safeParse(id);
    if (!p.success) throw new AppError("INVALID_INPUT", "请填写预约单编号");
    const data = { id: p.data, ...orderLinks(p.data) };
    return { data, text: linkText(data) };
  });
  h(itxia.command("cancel <id>").description("取消预约（不可撤销，需 --yes 确认）").option("--yes", "确认取消该预约单"), async (id: string, o: { yes?: boolean }) => {
    if (!o.yes) throw new AppError("INVALID_INPUT", "取消预约后无法恢复，请确认后使用 --yes 执行");
    const p = orderIdSchema.safeParse(id);
    if (!p.success) throw new AppError("INVALID_INPUT", "请填写预约单编号");
    const data = await service.cancel(p.data);
    return { data, text: `预约已取消\n${orderText(data)}` };
  });
  return itxia;
}

export function registerItxiaTools(tool: McpTool, service: ItxiaClient): void {
  tool("itxia_status", "按本人预约单编号查询 IT 侠处理状态、处理人及回复记录。", { id: orderIdSchema }, ({ id }) => service.status(id));
  tool("itxia_retrieve", "使用本人预约时的姓名和手机号找回当前 IT 侠预约并查询进度。", identityInputSchema.shape, (i) => service.retrieve(i));
  tool("itxia_create", "提交 IT 侠维修预约并回读；agreeTerms 表示已阅读并同意预约须知与服务条款。", { input: orderInputSchema, agreeTerms: z.literal(true) },
    ({ input }) => service.create(input), { destructiveHint: false });
  tool("itxia_cancel", "取消指定维修预约并回读；yes 为 true 确认取消。", { id: orderIdSchema, yes: z.literal(true) },
    ({ id }) => service.cancel(id), { destructiveHint: true });
  tool("itxia_open", "返回指定维修预约单的打开链接与方法。", { id: orderIdSchema }, async ({ id }) => ({ id, ...orderLinks(id) }));
}
