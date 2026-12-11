import type { Command } from "commander";
import { z } from "zod";
import { handle, type CommandRuntime } from "../../../src/core/command.js";
import type { McpTool } from "../../../src/mcp/tools.js";
import type { SoftwareClient } from "./client.js";

export function registerSoftwareCommands(program: Command, service: SoftwareClient, runtime: CommandRuntime): Command {
  const software = program.command("software").description("查询正版软件与下载官方安装包");
  const h = (cmd: Command, fn: (...a: any[]) => Promise<{ data: unknown; text: string }>) => handle(cmd, runtime, fn);

  h(software.command("list [query]").description("查询南大正版软件目录"), async (query?: string) => {
    const data = await service.list(query);
    return { data, text: data.map((i) => `${i.id}\t${i.name}\t${i.url}`).join("\n") };
  });
  h(software.command("show <id>").description("列出官方说明链接与安装包 ID"), async (id: string) => {
    const data = await service.show(id);
    return { data, text: [data.name, data.url, "官方说明：", ...data.links.map((l) => `${l.name}\t${l.url}`),
      "安装包（校内包需校园网或 VPN）：", ...data.files.map((f) => `${f.id}\t${f.url}`)].join("\n") };
  });
  h(software.command("download <id> <file-id>").description("下载所选安装包到本地，安装授权按官方指引完成").requiredOption("--output <path>", "本地保存路径"),
    async (id: string, fileId: string, o: { output: string }) => {
      const data = await service.download(id, fileId, o.output);
      return { data, text: `已保存 ${data.path}（${data.bytes} 字节）` };
    });
  return software;
}

export function registerSoftwareTools(tool: McpTool, service: SoftwareClient): void {
  tool("software_list", "查询南京大学正版软件目录。", { query: z.string().optional() }, ({ query }) => service.list(query));
  tool("software_show", "读取软件官方说明链接及安装包列表。", { id: z.string().min(1) }, ({ id }) => service.show(id));
  tool("software_download", "下载所选校园软件安装包，覆盖本地输出文件。", { id: z.string().min(1), fileId: z.string().min(1), output: z.string().min(1) },
    ({ id, fileId, output }) => service.download(id, fileId, output), { destructiveHint: true });
}
