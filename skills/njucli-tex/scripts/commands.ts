import { readFile } from "node:fs/promises";
import type { Command } from "commander";
import { z } from "zod";
import { handle, type CommandRuntime } from "../../../src/core/command.js";
import { optionalPositiveInteger } from "../../../src/core/options.js";
import type { McpTool } from "../../../src/mcp/tools.js";
import type { TexProject, TexServices } from "./client.js";

const projectText = (p: TexProject) => `${p.name}\t${p.projectKey}\t${p.versionNo}\t${p.url}`;

export function registerTexCommands(program: Command, s: TexServices, runtime: CommandRuntime): Command {
  const tex = program.command("tex").description("使用南京大学 TeXPage 写作平台");
  const h = (cmd: Command, fn: (...a: any[]) => Promise<{ data: unknown; text: string }>) => handle(cmd, runtime, fn);
  const run = s.run;

  h(tex.command("templates").description("列出官方 LaTeX 模板及其模板编号").option("--page <page>", "页码"), async (o: { page?: string }) => {
    const data = await run((c) => c.templates(optionalPositiveInteger(o.page, "--page")));
    return { data, text: [...data.items.map((i) => `${i.name}\t${i.key}`), ...(data.hasMore ? ["还有下一页，使用 --page 继续查询"] : [])].join("\n") || "无" };
  });
  h(tex.command("projects [query]").description("列出或搜索我的 TeX 项目").option("--page <page>", "页码"), async (query: string | undefined, o: { page?: string }) => {
    const data = await run((c) => c.projects(query, optionalPositiveInteger(o.page, "--page")));
    return { data, text: [...data.items.map(projectText), ...(data.hasMore ? ["还有下一页，使用 --page 继续查询"] : [])].join("\n") || "无" };
  });
  h(tex.command("create <name>").description("新建空白 TeX 项目并核对创建结果"), async (name: string) => { const d = await run((c) => c.create(name)); return { data: d, text: projectText(d) }; });
  h(tex.command("from-template <template-key>").description("按模板新建 TeX 项目并核对创建结果"), async (k: string) => { const d = await run((c) => c.createFromTemplate(k)); return { data: d, text: projectText(d) }; });
  h(tex.command("rename <project-key> <name>").description("重命名 TeX 项目并核对修改结果"), async (k: string, name: string) => { const d = await run((c) => c.rename(k, name)); return { data: d, text: projectText(d) }; });
  h(tex.command("download <project-key>").description("下载指定版本的 TeX 项目 ZIP，替换指定输出文件").requiredOption("--version <version-no>", "projects 返回的版本号").requiredOption("--output <path>", "保存路径"),
    async (k: string, o: { version: string; output: string }) => { const d = await s.download(k, o.version, o.output); return { data: d, text: `${d.path}\t${d.bytes} bytes` }; });
  h(tex.command("files <project-key>").description("列出指定版本的项目文件").requiredOption("--version <version-no>", "projects 返回的版本号"),
    async (k: string, o: { version: string }) => { const d = await run((c) => c.files(k, o.version)); return { data: d, text: d.map((f) => `${f.isDir ? "目录" : "文件"}\t${f.path}\t${f.fileKey}`).join("\n") || "无" }; });
  h(tex.command("pdf <project-key>").description("下载最近编译的 PDF，替换指定输出文件").requiredOption("--version <version-no>", "projects 返回的版本号").requiredOption("--output <path>", "PDF 保存路径"),
    async (k: string, o: { version: string; output: string }) => { const d = await s.pdf(k, o.version, o.output); return { data: d, text: `${d.path}\t${d.bytes} bytes` }; });
  h(tex.command("compile <project-key> <file-path>").description("编译指定 LaTeX 文件并下载 PDF，替换指定输出文件").requiredOption("--version <version-no>", "projects 返回的版本号").requiredOption("--output <path>", "PDF 保存路径"),
    async (k: string, p: string, o: { version: string; output: string }) => { const d = await s.compile(k, o.version, p, o.output); return { data: d, text: `${d.path}\t${d.bytes} bytes` }; });
  h(tex.command("log <project-key>").description("读取最近一次编译日志，供定位 LaTeX 错误").requiredOption("--version <version-no>", "projects 返回的版本号"),
    async (k: string, o: { version: string }) => { const d = await run((c) => c.log(k, o.version)); return { data: d, text: d }; });
  h(tex.command("read <project-key> <file-key>").description("读取项目文本文件正文").requiredOption("--version <version-no>", "projects 返回的版本号"),
    async (k: string, fk: string, o: { version: string }) => { const d = await run((c) => c.read(k, o.version, fk)); return { data: d, text: d }; });
  h(tex.command("write <project-key> <file-path>").description("用本地 UTF-8 正文替换项目文件并核对保存结果").requiredOption("--version <version-no>", "projects 返回的版本号").requiredOption("--input <local-path>", "本地 UTF-8 文件路径"),
    async (k: string, p: string, o: { version: string; input: string }) => {
      const content = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(o.input));
      const d = await s.write(k, o.version, p, content);
      return { data: d, text: `${d.path}\t${d.bytes} bytes` };
    });
  h(tex.command("upload <project-key> <local-file>").description("上传单个文件到项目根目录，同名文件直接替换并核对内容").requiredOption("--version <version-no>", "projects 返回的版本号"),
    async (k: string, local: string, o: { version: string }) => { const d = await s.upload(k, o.version, local); return { data: d, text: `${d.path}\t${d.fileKey}\t${d.bytes} bytes` }; });
  return tex;
}

export function registerTexTools(tool: McpTool, s: TexServices): void {
  const run = s.run, project = { projectKey: z.string().min(1), versionNo: z.string().min(1) };
  tool("tex_projects", "List the student's TeXPage projects and current version identifiers.", { query: z.string().optional(), page: z.number().int().min(1).optional() }, ({ query, page }) => run((c) => c.projects(query, page)));
  tool("tex_templates", "List TeXPage templates without creating a project.", { page: z.number().int().min(1).optional() }, ({ page }) => run((c) => c.templates(page)));
  tool("tex_files", "List the file paths and identifiers in a TeX project version.", project, ({ projectKey, versionNo }) => run((c) => c.files(projectKey, versionNo)));
  tool("tex_read", "Read an existing UTF-8 text file by its project file identifier.", { ...project, fileKey: z.string().min(1) }, ({ projectKey, versionNo, fileKey }) => run((c) => c.read(projectKey, versionNo, fileKey)));
  tool("tex_log", "Read the latest compiler log without starting a compilation.", project, ({ projectKey, versionNo }) => run((c) => c.log(projectKey, versionNo)));
  tool("tex_create", "创建空白 TeX 项目并核对结果。", { name: z.string().trim().min(1) }, ({ name }) => run((c) => c.create(name)), { destructiveHint: false });
  tool("tex_from_template", "按指定模板创建 TeX 项目并核对结果。", { templateKey: z.string().min(1) }, ({ templateKey }) => run((c) => c.createFromTemplate(templateKey)), { destructiveHint: false });
  tool("tex_rename", "重命名指定 TeX 项目并核对结果。", { projectKey: project.projectKey, name: z.string().trim().min(1) }, ({ projectKey, name }) => run((c) => c.rename(projectKey, name)), { destructiveHint: true });
  tool("tex_download", "下载指定版本的项目 ZIP，覆盖本地输出文件。", { ...project, output: z.string().min(1) }, ({ projectKey, versionNo, output }) => s.download(projectKey, versionNo, output), { destructiveHint: true });
  tool("tex_pdf", "下载最近编译的 PDF，覆盖本地输出文件。", { ...project, output: z.string().min(1) }, ({ projectKey, versionNo, output }) => s.pdf(projectKey, versionNo, output), { destructiveHint: true });
  tool("tex_compile", "编译指定 LaTeX 文件，核对本次编译结果并保存 PDF。", { ...project, path: z.string().min(1), output: z.string().min(1) }, ({ projectKey, versionNo, path, output }) => s.compile(projectKey, versionNo, path, output), { destructiveHint: true });
  tool("tex_write", "使用 content 正文替换指定项目文件并回读核对。", { ...project, path: z.string().min(1), content: z.string() }, ({ projectKey, versionNo, path, content }) => s.write(projectKey, versionNo, path, content), { destructiveHint: true });
  tool("tex_upload", "上传本地文件至项目根目录，同名文件覆盖并核对内容。", { ...project, input: z.string().min(1) }, ({ projectKey, versionNo, input }) => s.upload(projectKey, versionNo, input), { destructiveHint: true });
}
