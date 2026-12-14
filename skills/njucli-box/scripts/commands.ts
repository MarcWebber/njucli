import { Option, type Command } from "commander";
import { z } from "zod";
import { handle, type CommandRuntime, type FormatOptions } from "../../../src/core/command.js";
import { saveFile } from "../../../src/core/fs.js";
import { optionalPositiveInteger } from "../../../src/core/options.js";
import type { McpTool } from "../../../src/mcp/tools.js";
import { BOX_PERMISSIONS, BOX_SHARE_TYPES, type BoxClient, type BoxPermission, type BoxServices, type BoxShareType } from "./client.js";
import { checkDocumentEdit, documentContentSchema, documentSnapshotSchema, readDocumentInput } from "./documents.js";
import { chartSchema, chartWhiteboard, checkWhiteboardEdit, whiteboardContentSchema, whiteboardSnapshotSchema } from "./whiteboards.js";

type Options = FormatOptions & {
  path?: string; repo?: string; page?: string; pageSize?: string; cursor?: string;
  output?: string; parent?: string; replace?: boolean; directory?: boolean; input?: string; base?: string;
  password?: string; expireDays?: string; previewOnly?: boolean;
  type?: BoxShareType; permission?: BoxPermission; after?: string;
};

export function registerBoxCommands(program: Command, run: BoxServices, runtime: CommandRuntime): Command {
  const box = program.command("box").alias("njubox").description("使用南大云盘：在线文档、文件、资料库、分享与协作");
  const on = (cmd: Command, fn: (...a: any[]) => Promise<unknown>) => handle(cmd, runtime, async (...a: unknown[]) => {
    const data = await fn(...a);
    return { data, text: boxText(data) };
  });
  const pages = (c: Command) => c.option("--page <page>", "页码，从 1 开始").option("--page-size <count>", "每页条数，默认 25");
  const links = (c: Command) => c.option("--password <password>", "链接访问密码").option("--expire-days <days>", "链接有效天数，省略采用学校设置");
  const recipients = (c: Command) => c.addOption(new Option("--type <type>", "共享对象类型").choices(BOX_SHARE_TYPES).default("user"));
  const page = (o: Options) => optionalPositiveInteger(o.page, "--page");
  const pageSize = (o: Options) => optionalPositiveInteger(o.pageSize, "--page-size");
  const linkOpts = (o: Options) => ({ password: o.password, expireDays: optionalPositiveInteger(o.expireDays, "--expire-days"), previewOnly: o.previewOnly });
  const readOut = async (o: Options, label: string, load: () => Promise<Record<string, unknown> & { url: string }>) => {
    const data = await load();
    if (!o.output) return { data, text: JSON.stringify(data, null, 2) };
    const file = await saveFile(o.output, JSON.stringify(data, null, 2) + "\n");
    return { data: { ...data, file }, text: `${data.url}\n${label}：${file.path}` };
  };

  on(box.command("info").description("查看云盘账号与存储用量"), () => run((c) => c.info()));
  on(box.command("repos").description("列出本人、共享及群组资料库"), () => run((c) => c.repos()));
  on(box.command("create-repo <name>").description("创建资料库并回读"), (name: string) => run((c) => c.createRepo(name)));
  on(box.command("rename-repo <repo-id> <name>").description("重命名资料库并回读"), (repo: string, name: string) => run((c) => c.renameRepo(repo, name)));
  on(box.command("remove-repo <repo-id>").description("删除指定资料库并核对"), (repo: string) => run((c) => c.removeRepo(repo)));
  on(box.command("deleted-repos").description("列出可恢复的已删除资料库"), () => run((c) => c.deletedRepos()));
  on(box.command("restore-repo <repo-id>").description("恢复已删除资料库并回读"), (repo: string) => run((c) => c.restoreRepo(repo)));

  on(box.command("list <repo-id> [path]").description("列出目录内容，默认根目录"), (repo: string, path: string | undefined) => run((c) => c.list(repo, path)));
  on(box.command("scan [repo-id]").description("递归扫描资料库；省略标识时扫描全部普通资料库").option("--path <path>", "扫描起始目录，默认 /"),
    (repo: string | undefined, o: Options) => run((c) => c.scan(repo, o.path)));
  on(pages(box.command("search <query>").description("搜索文件名与内容").option("--repo <repo-id>", "限定资料库")),
    (query: string, o: Options) => run((c) => c.search(query, o.repo, page(o), pageSize(o))));
  on(box.command("detail <repo-id> <path>").description("查看文件或目录标识、大小、权限与锁定状态"), (repo: string, path: string) => run((c) => c.detail(repo, path)));
  on(box.command("link <repo-id> <path>").description("获取官方内部链接，用于预览与在线编辑"), (repo: string, path: string) => run((c) => c.link(repo, path)));

  on(box.command("doc-create <repo-id> <path>").description("创建 .sdoc 在线文档、写入正文并回读").requiredOption("--input <path>", "SeaDoc 正文 JSON，见 Skill 文档示例"),
    async (repo: string, path: string, o: Options) => {
      const content = await readDocumentInput(o.input!, documentContentSchema);
      checkDocumentEdit(content);
      return run((c) => c.docCreate(repo, path, content));
    });
  handle(box.command("doc-read <repo-id> <path>").description("读取在线文档的最新正文、版本与固定链接").option("--output <path>", "保存原文快照 JSON，供更新时作为 --base"),
    runtime, (repo: string, path: string, o: Options) => readOut(o, "原文已保存", () => run((c) => c.docRead(repo, path))));
  on(box.command("doc-update <repo-id> <path>").description("对比原文后更新正文，保存并回读；已打开的网页需刷新")
    .requiredOption("--input <path>", "修改后的 SeaDoc 正文 JSON").requiredOption("--base <path>", "doc-read 导出的原文快照；保留原样"),
    async (repo: string, path: string, o: Options) => {
      const content = await readDocumentInput(o.input!, documentContentSchema);
      const base = await readDocumentInput(o.base!, documentSnapshotSchema);
      checkDocumentEdit(content, base);
      return run((c) => c.docUpdate(repo, path, content, base));
    });

  on(box.command("whiteboard-create <repo-id> <path>").description("创建可在线编辑的 .exdraw 白板，保存并回读").option("--input <path>", "Excalidraw JSON；省略时创建空白画布"),
    async (repo: string, path: string, o: Options) => {
      const content = o.input ? await readDocumentInput(o.input, whiteboardContentSchema) : { elements: [] };
      checkWhiteboardEdit(content);
      return run((c) => c.whiteboardCreate(repo, path, content));
    });
  handle(box.command("whiteboard-read <repo-id> <path>").description("读取白板的原生元素、版本与在线编辑链接").option("--output <path>", "保存白板快照 JSON，供更新时作为 --base"),
    runtime, (repo: string, path: string, o: Options) => readOut(o, "白板快照已保存", () => run((c) => c.whiteboardRead(repo, path))));
  on(box.command("whiteboard-update <repo-id> <path>").description("对比原白板后更新，核对编辑器与落盘内容")
    .requiredOption("--input <path>", "修改后的 Excalidraw JSON").requiredOption("--base <path>", "whiteboard-read 保存的原白板快照"),
    async (repo: string, path: string, o: Options) => {
      const content = await readDocumentInput(o.input!, whiteboardContentSchema);
      const base = await readDocumentInput(o.base!, whiteboardSnapshotSchema);
      checkWhiteboardEdit(content, base);
      return run((c) => c.whiteboardUpdate(repo, path, content, base));
    });
  on(box.command("chart-create <repo-id> <path>").description("从数据创建可在线编辑的柱状图或折线图（.exdraw）").requiredOption("--input <path>", "图表 JSON：title、kind、labels、series，见 Skill 示例"),
    async (repo: string, path: string, o: Options) => {
      const chart = await readDocumentInput(o.input!, chartSchema);
      return run((c) => c.whiteboardCreate(repo, path, chartWhiteboard(chart)));
    });
  on(box.command("doc-embed-whiteboard <repo-id> <path> <board-repo> <board-path>").description("将云盘白板或图表嵌入在线文档，保存并回读")
    .requiredOption("--base <path>", "doc-read 保存的原文快照").option("--after <block-id>", "插入到指定正文块之后；默认追加到末尾"),
    async (repo: string, path: string, boardRepo: string, boardPath: string, o: Options) => {
      const base = await readDocumentInput(o.base!, documentSnapshotSchema);
      return run((c) => c.docEmbedWhiteboard(repo, path, boardRepo, boardPath, base, o.after));
    });

  on(box.command("download <repo-id> <path>").description("下载文件或递归下载目录，覆盖指定本地文件").requiredOption("--output <path>", "本地文件或目录"),
    (repo: string, path: string, o: Options) => run((c) => c.download(repo, path, o.output!)));
  on(box.command("upload <repo-id> <local-path>").description("上传文件或目录并逐文件核对字节").option("--parent <path>", "云盘目标目录，默认 /").option("--replace", "替换同名文件；默认采用学校的同名自动改名"),
    (repo: string, local: string, o: Options) => run((c) => c.upload(repo, local, o.parent, o.replace)));
  on(box.command("mkdir <repo-id> <path>").description("创建目录及父目录并回读"), (repo: string, path: string) => run((c) => c.mkdir(repo, path)));
  on(box.command("rename <repo-id> <path> <name>").description("重命名文件或目录并回读"), (repo: string, path: string, name: string) => run((c) => c.rename(repo, path, name)));
  on(box.command("remove <repo-id> <path>").description("删除指定文件或目录并核对"), (repo: string, path: string) => run((c) => c.remove(repo, path)));
  on(box.command("copy <repo-id> <path> <destination-repo> <destination-dir>").description("复制文件或目录，等待完成后回读"),
    (repo: string, path: string, destRepo: string, dest: string) => run((c) => c.copy(repo, path, destRepo, dest)));
  on(box.command("move <repo-id> <path> <destination-repo> <destination-dir>").description("移动文件或目录，核对目标和来源"),
    (repo: string, path: string, destRepo: string, dest: string) => run((c) => c.move(repo, path, destRepo, dest)));

  on(pages(box.command("shares [repo-id]").description("列出分享链接及撤销所需的 id").option("--path <path>", "限定文件或目录")),
    (repo: string | undefined, o: Options) => run((c) => c.shares(repo, o.path, page(o), pageSize(o))));
  on(links(box.command("share <repo-id> <path>").description("创建文件或目录分享链接并回读").option("--preview-only", "仅预览，关闭下载权限")),
    (repo: string, path: string, o: Options) => run((c) => c.share(repo, path, linkOpts(o))));
  on(box.command("unshare <link-id>").description("撤销分享链接并核对"), (link: string) => run((c) => c.unshare(link)));
  on(box.command("upload-links [repo-id]").description("列出收集文件的上传链接").option("--path <path>", "限定目录"),
    (repo: string | undefined, o: Options) => run((c) => c.uploadLinks(repo, o.path)));
  on(links(box.command("upload-link <repo-id> <path>").description("为目录创建收集文件的上传链接并回读")),
    (repo: string, path: string, o: Options) => run((c) => c.uploadLink(repo, path, linkOpts(o))));
  on(box.command("revoke-upload-link <link-id>").description("撤销上传链接并核对"), (link: string) => run((c) => c.revokeUploadLink(link)));

  on(box.command("starred").description("列出收藏的文件和目录"), () => run((c) => c.starred()));
  on(box.command("star <repo-id> <path>").description("收藏文件或目录并回读"), (repo: string, path: string) => run((c) => c.star(repo, path)));
  on(box.command("unstar <repo-id> <path>").description("取消收藏并回读"), (repo: string, path: string) => run((c) => c.unstar(repo, path)));
  on(box.command("lock <repo-id> <path>").description("锁定文件并核对"), (repo: string, path: string) => run((c) => c.lock(repo, path)));
  on(box.command("unlock <repo-id> <path>").description("解除文件锁定并核对"), (repo: string, path: string) => run((c) => c.unlock(repo, path)));
  on(pages(box.command("history <repo-id>").description("分页查询资料库版本历史")), (repo: string, o: Options) => run((c) => c.history(repo, page(o), pageSize(o))));
  on(box.command("trash <repo-id>").description("查看回收站，返回恢复所需的路径与 commitId").option("--path <path>", "回收站目录，默认 /").option("--cursor <cursor>", "上一页返回的 cursor"),
    (repo: string, o: Options) => run((c) => c.trash(repo, o.path, o.cursor)));
  on(box.command("restore <repo-id> <path> <commit-id>").description("从指定版本恢复文件或目录并回读").option("--directory", "恢复目录"),
    (repo: string, path: string, commit: string, o: Options) => run((c) => c.restore(repo, path, commit, o.directory)));
  on(box.command("groups").description("列出可共享的群组标识"), () => run((c) => c.groups()));
  on(recipients(box.command("collaborators <repo-id>").description("查询资料库或目录的协作权限").option("--path <path>", "共享目录，默认 /")),
    (repo: string, o: Options) => run((c) => c.collaborators(repo, o.path, o.type)));
  on(recipients(box.command("share-to <repo-id> <path> <recipient>").description("共享目录或资料库给指定账号或群组并核对")
    .addOption(new Option("--permission <permission>", "r 为只读，rw 为读写").choices(BOX_PERMISSIONS).default("r"))),
    (repo: string, path: string, recipient: string, o: Options) => run((c) => c.shareTo(repo, path, o.type!, recipient, o.permission)));
  on(recipients(box.command("unshare-to <repo-id> <path> <recipient>").description("撤销指定账号或群组的共享权限并核对")),
    (repo: string, path: string, recipient: string, o: Options) => run((c) => c.unshareTo(repo, path, o.type!, recipient)));
  return box;
}

export function registerBoxTools(tool: McpTool, run: BoxServices): void {
  const repoId = z.string().min(1).describe("南大云盘资料库 ID，来自 box_repos");
  const path = z.string().startsWith("/").describe("云盘绝对路径");
  const pages = { page: z.number().int().min(1).optional(), pageSize: z.number().int().min(1).optional() };
  const call = <S extends z.ZodRawShape>(name: string, desc: string, schema: S, op: (c: BoxClient, a: z.output<z.ZodObject<S>>) => Promise<unknown>, destructiveHint?: boolean) =>
    tool(name, desc, schema, (a) => run((c) => op(c, a)), destructiveHint === undefined ? undefined : { destructiveHint });

  call("box_info", "查看南大云盘存储用量。", {}, (c) => c.info());
  call("box_repos", "列出当前账号可见的南大云盘资料库。", {}, (c) => c.repos());
  call("box_list", "列出云盘目录内容。", { repoId, path: path.optional() }, (c, a) => c.list(a.repoId, a.path));
  call("box_scan", "递归扫描指定或全部普通资料库，返回文件、目录与大小。", { repoId: repoId.optional(), path: path.optional() }, (c, a) => c.scan(a.repoId, a.path));
  call("box_search", "搜索云盘文件名与内容。", { query: z.string().min(1), repoId: repoId.optional(), ...pages }, (c, a) => c.search(a.query, a.repoId, a.page, a.pageSize));
  call("box_detail", "查看云盘文件或目录详情。", { repoId, path }, (c, a) => c.detail(a.repoId, a.path));
  call("box_link", "返回云盘官方内部链接，供预览和在线编辑。", { repoId, path }, (c, a) => c.link(a.repoId, a.path));
  call("box_doc_read", "读取 SeaDoc 在线文档的最新结构化正文、版本和固定链接。", { repoId, path: path.endsWith(".sdoc") }, (c, a) => c.docRead(a.repoId, a.path));
  call("box_whiteboard_read", "读取云盘 Excalidraw 白板或图表的原生元素、版本与在线编辑链接。", { repoId, path: path.endsWith(".exdraw") }, (c, a) => c.whiteboardRead(a.repoId, a.path));
  call("box_shares", "分页列出已有分享链接，含 url 与用于撤销的 id。", { repoId: repoId.optional(), path: path.optional(), ...pages }, (c, a) => c.shares(a.repoId, a.path, a.page, a.pageSize));
  call("box_upload_links", "查询已有收集文件的上传链接。", { repoId: repoId.optional(), path: path.optional() }, (c, a) => c.uploadLinks(a.repoId, a.path));
  call("box_starred", "查询云盘收藏。", {}, (c) => c.starred());
  call("box_history", "分页查询资料库版本历史。", { repoId, ...pages }, (c, a) => c.history(a.repoId, a.page, a.pageSize));
  call("box_trash", "查询回收站，返回恢复标识和分页 cursor。", { repoId, path: path.optional(), cursor: z.string().min(1).optional() }, (c, a) => c.trash(a.repoId, a.path, a.cursor));
  call("box_deleted_repos", "查询可恢复的已删除资料库。", {}, (c) => c.deletedRepos());
  call("box_groups", "查询可共享的群组。", {}, (c) => c.groups());
  call("box_collaborators", "查询云盘目录或资料库的协作成员与权限。", { repoId, path: path.optional(), type: z.enum(BOX_SHARE_TYPES).optional() }, (c, a) => c.collaborators(a.repoId, a.path, a.type));

  call("box_create_repo", "创建资料库并回读。", { name: z.string().trim().min(1) }, (c, a) => c.createRepo(a.name), false);
  call("box_rename_repo", "重命名指定资料库并回读。", { repoId, name: z.string().trim().min(1) }, (c, a) => c.renameRepo(a.repoId, a.name), true);
  call("box_remove_repo", "删除指定资料库并核对。", { repoId }, (c, a) => c.removeRepo(a.repoId), true);
  call("box_restore_repo", "恢复已删除资料库并回读。", { repoId }, (c, a) => c.restoreRepo(a.repoId), false);
  call("box_doc_create", "创建 SeaDoc 在线文档，写入正文并回读。", { repoId, path: path.endsWith(".sdoc"), content: documentContentSchema },
    (c, a) => { checkDocumentEdit(a.content); return c.docCreate(a.repoId, a.path, a.content); }, false);
  call("box_doc_update", "对比原文快照后更新 SeaDoc 正文并回读；base 使用 box_doc_read 的结果。", { repoId, path: path.endsWith(".sdoc"), content: documentContentSchema, base: documentSnapshotSchema },
    (c, a) => { checkDocumentEdit(a.content, a.base); return c.docUpdate(a.repoId, a.path, a.content, a.base); }, true);
  call("box_whiteboard_create", "创建可在线编辑的白板并回读；省略 content 创建空白画布。", { repoId, path: path.endsWith(".exdraw"), content: whiteboardContentSchema.default({ elements: [] }) },
    (c, a) => { checkWhiteboardEdit(a.content); return c.whiteboardCreate(a.repoId, a.path, a.content); }, false);
  call("box_whiteboard_update", "对比原白板后更新并回读；base 使用 box_whiteboard_read 的结果。", { repoId, path: path.endsWith(".exdraw"), content: whiteboardContentSchema, base: whiteboardSnapshotSchema },
    (c, a) => { checkWhiteboardEdit(a.content, a.base); return c.whiteboardUpdate(a.repoId, a.path, a.content, a.base); }, true);
  call("box_chart_create", "从数据创建可编辑的柱状图或折线图并回读。", { repoId, path: path.endsWith(".exdraw"), chart: chartSchema },
    (c, a) => c.whiteboardCreate(a.repoId, a.path, chartWhiteboard(a.chart)), false);
  call("box_doc_embed_whiteboard", "将云盘白板或图表嵌入在线文档并回读。", {
    repoId, path: path.endsWith(".sdoc"), boardRepo: repoId, boardPath: path.endsWith(".exdraw"), base: documentSnapshotSchema, after: z.string().min(1).optional(),
  }, (c, a) => c.docEmbedWhiteboard(a.repoId, a.path, a.boardRepo, a.boardPath, a.base, a.after), true);
  call("box_download", "下载云盘文件或目录到本地，覆盖指定输出。", { repoId, path, output: z.string().min(1) }, (c, a) => c.download(a.repoId, a.path, a.output), true);
  call("box_upload", "上传本地文件或目录并逐文件核对；replace 为 true 时覆盖同名文件。", { repoId, local: z.string().min(1), parent: path.optional(), replace: z.boolean().optional() },
    (c, a) => c.upload(a.repoId, a.local, a.parent, a.replace), true);
  call("box_mkdir", "创建目录及父目录并回读。", { repoId, path }, (c, a) => c.mkdir(a.repoId, a.path), false);
  call("box_rename", "重命名指定文件或目录并回读。", { repoId, path, name: z.string().min(1) }, (c, a) => c.rename(a.repoId, a.path, a.name), true);
  call("box_remove", "删除指定文件或目录并核对。", { repoId, path }, (c, a) => c.remove(a.repoId, a.path), true);
  call("box_copy", "复制文件或目录，等待完成后回读。", { repoId, path, destinationRepo: repoId, destinationDir: path },
    (c, a) => c.copy(a.repoId, a.path, a.destinationRepo, a.destinationDir), true);
  call("box_move", "移动文件或目录，核对目标和来源。", { repoId, path, destinationRepo: repoId, destinationDir: path },
    (c, a) => c.move(a.repoId, a.path, a.destinationRepo, a.destinationDir), true);
  call("box_share", "创建指定文件或目录的分享链接并回读。", { repoId, path, password: z.string().optional(), expireDays: z.number().int().positive().optional(), previewOnly: z.boolean().optional() },
    (c, { repoId: r, path: p, ...o }) => c.share(r, p, o), false);
  call("box_unshare", "撤销指定分享链接并核对。", { linkId: z.string().min(1) }, (c, a) => c.unshare(a.linkId), true);
  call("box_upload_link", "为指定目录创建收集文件的上传链接并回读。", { repoId, path, password: z.string().optional(), expireDays: z.number().int().positive().optional() },
    (c, { repoId: r, path: p, ...o }) => c.uploadLink(r, p, o), false);
  call("box_revoke_upload_link", "撤销指定上传链接并核对。", { linkId: z.string().min(1) }, (c, a) => c.revokeUploadLink(a.linkId), true);
  call("box_star", "收藏指定文件或目录并回读。", { repoId, path }, (c, a) => c.star(a.repoId, a.path), false);
  call("box_unstar", "取消指定文件或目录的收藏并回读。", { repoId, path }, (c, a) => c.unstar(a.repoId, a.path), true);
  call("box_lock", "锁定指定文件并核对。", { repoId, path }, (c, a) => c.lock(a.repoId, a.path), true);
  call("box_unlock", "解除指定文件锁定并核对。", { repoId, path }, (c, a) => c.unlock(a.repoId, a.path), true);
  call("box_restore", "从指定版本恢复文件或目录并回读。", { repoId, path, commitId: z.string().min(1), directory: z.boolean().optional() },
    (c, a) => c.restore(a.repoId, a.path, a.commitId, a.directory), true);
  call("box_share_to", "将指定资料库或目录共享给用户或群组并回读权限。", { repoId, path, type: z.enum(BOX_SHARE_TYPES), recipient: z.string().min(1), permission: z.enum(BOX_PERMISSIONS) },
    (c, a) => c.shareTo(a.repoId, a.path, a.type, a.recipient, a.permission), true);
  call("box_unshare_to", "移除指定用户或群组的共享权限并核对。", { repoId, path, type: z.enum(BOX_SHARE_TYPES), recipient: z.string().min(1) },
    (c, a) => c.unshareTo(a.repoId, a.path, a.type, a.recipient), true);
}

function boxText(data: unknown): string {
  if (Array.isArray(data)) return data.length ? data.map(boxText).join("\n") : "共 0 项";
  if (data && typeof data === "object") {
    const row = data as Record<string, unknown>;
    if (row.url) return `${row.url}\n${row.id ? `id: ${row.id}\n` : ""}${row.path ?? ""}`.trim();
    if (row.entries) return `${boxText(row.entries)}\n${JSON.stringify(Object.fromEntries(Object.entries(row).filter(([k]) => k !== "entries")))}`;
    if (row.path || row.name || row.repo_name) return Object.entries(row).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${v}`).join("\t");
  }
  return JSON.stringify(data, null, 2);
}
