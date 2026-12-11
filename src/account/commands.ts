import type { Command } from "commander";
import { z } from "zod";
import type { SkillRuntime } from "../app/runtime.js";
import { handle, type CommandRuntime } from "../core/command.js";
import type { McpTool } from "../mcp/tools.js";

export type AccountServices = ReturnType<typeof createAccountServices>;

export function createAccountServices({ accountStore }: SkillRuntime) {
  return {
    current: async () => (await accountStore.current()).name,
    list: async () => (await accountStore.list()).map((a) => a.name),
    add: async (name: string) => (await accountStore.add(name)).name,
    use: async (name: string) => (await accountStore.use(name)).name,
    remove: (name: string) => accountStore.remove(name),
  };
}

export function registerAccountCommands(program: Command, service: AccountServices, runtime: CommandRuntime): Command {
  const account = program.command("account").description("管理本机隔离账号");
  const h = (cmd: Command, fn: (...a: any[]) => Promise<{ data: unknown; text: string }>) => handle(cmd, runtime, fn);
  h(account.command("current").description("显示当前账号"), async () => { const d = await service.current(); return { data: d, text: d }; });
  h(account.command("list").description("列出本机账号"), async () => { const d = await service.list(); return { data: d, text: d.length ? d.join("\n") : "无" }; });
  h(account.command("add <name>").description("新增并切换到账号"), async (name: string) => { const d = await service.add(name); return { data: d, text: d }; });
  h(account.command("use <name>").description("切换当前账号"), async (name: string) => { const d = await service.use(name); return { data: d, text: d }; });
  h(account.command("remove <name>").description("移除本机账号"), async (name: string) => { await service.remove(name); return { data: { name, removed: true }, text: `已移除账号 ${name}` }; });
  return account;
}

export function registerAccountTools(tool: McpTool, service: AccountServices): void {
  const name = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
  tool("account_current", "显示当前本地账号。", {}, () => service.current());
  tool("account_list", "列出本地隔离账号。", {}, () => service.list());
  tool("account_add", "新增并切换到本地账号。", { name }, (a) => service.add(a.name), { destructiveHint: false });
  tool("account_use", "切换当前本地账号及其业务身份。", { name }, (a) => service.use(a.name), { destructiveHint: true });
  tool("account_remove", "移除指定本地账号及其凭据和会话目录。", { name }, async (a) => { await service.remove(a.name); return { name: a.name, removed: true }; }, { destructiveHint: true });
}
