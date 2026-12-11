import { lstat, mkdir, readFile, readdir } from "node:fs/promises";
import { basename, dirname, join, posix, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AccountRecord } from "../../../src/account/types.js";
import type { SkillRuntime } from "../../../src/app/runtime.js";
import { withBrowserSession } from "../../../src/auth/browser-session.js";
import type { AuthCredentials, AuthSessionDriver } from "../../../src/auth/types.js";
import { AppError } from "../../../src/core/errors.js";
import { readJsonFile, saveFile } from "../../../src/core/fs.js";
import { requiredText } from "../../../src/core/guards.js";
import type { FetchLike } from "../../../src/core/types.js";
import { documentContentSchema, type DocumentContent, type DocumentSnapshot } from "./documents.js";
import { whiteboardContentSchema, type WhiteboardContent, type WhiteboardSnapshot } from "./whiteboards.js";

export const BOX_URL = "https://box.nju.edu.cn";
export const BOX_SHARE_TYPES = ["user", "group"] as const;
export const BOX_PERMISSIONS = ["r", "rw"] as const;
export type BoxShareType = typeof BOX_SHARE_TYPES[number];
export type BoxPermission = typeof BOX_PERMISSIONS[number];
export type BoxServices = <T>(operation: (client: BoxClient) => Promise<T>) => Promise<T>;

const repoSchema = z.object({ id: z.string(), name: z.string(), size: z.number().optional(),
  permission: z.string(), encrypted: z.boolean(), type: z.string() });
const entrySchema = z.object({ id: z.string(), name: z.string(), type: z.enum(["file", "dir"]),
  size: z.number().optional(), mtime: z.number().optional(), parent_dir: z.string().optional(),
  permission: z.string().optional(), starred: z.boolean().optional(), is_locked: z.boolean().optional() });
const shareSchema = z.object({ token: z.string(), link: z.string(), repo_id: z.string(), path: z.string(),
  is_dir: z.boolean().optional(), expire_date: z.string().nullable().optional(),
  expiration_time: z.string().nullable().optional(), is_expired: z.boolean().optional(),
  password: z.string().nullable().optional(), permissions: z.object({
    can_download: z.boolean().optional(), can_edit: z.boolean().optional(), can_upload: z.boolean().optional(),
  }).optional() });
const remoteDocSchema = documentContentSchema.extend({ version: z.number().int().nonnegative() }).passthrough();
const remoteBoardSchema = whiteboardContentSchema.extend({ version: z.number().int().nonnegative() }).passthrough();

interface BoxEntry {
  id: string; repoId: string; path: string; name: string; type: "file" | "dir";
  size: number | undefined; modified: number | undefined; permission: string | undefined;
  starred: boolean | undefined; locked: boolean | undefined;
}
interface BoxLinkOptions { password?: string | undefined; expireDays?: number | undefined; previewOnly?: boolean | undefined }
interface DocumentSession { docUuid: string; server: string; token: string }

export const boxSessionDriver: AuthSessionDriver = {
  probe: (account: AccountRecord) => withBrowserSession(account, true, (s) => new BoxClient(s.request).hasSession()),
  login: (account: AccountRecord) => withBrowserSession(account, false, async (session) => {
    const client = new BoxClient(session.request);
    if (await client.hasSession()) return true;
    const page = await session.page();
    await page.goto(`${BOX_URL}/accounts/login/`, { waitUntil: "domcontentloaded" });
    const credentials = await readJsonFile<AuthCredentials>(join(account.configDir, "auth.json"));
    if (credentials && new URL(page.url()).pathname === "/accounts/login/") {
      await page.locator('input[name="login"]').fill(credentials.username);
      await page.locator('input[name="password"]').fill(credentials.password);
      await Promise.all([page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 30_000 }), page.locator('#login-form button[type="submit"]').click()]);
      await page.waitForLoadState("domcontentloaded");
      if (new URL(page.url()).pathname === "/accounts/login/") {
        const message = (await page.locator("#login-form .error").innerText()).trim();
        if (message) throw new AppError("AUTH_REQUIRED", `南大云盘登录：${message}`);
      }
    }
    try { await session.completeLogin((url) => url.hostname === "box.nju.edu.cn" && !url.pathname.startsWith("/accounts/")); }
    catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") throw new AppError("USER_ACTION_REQUIRED", "南大云盘登录需在官方页面完成验证");
      throw error;
    }
    return client.hasSession();
  }),
};

export function createBoxServices(runtime: SkillRuntime): BoxServices {
  return (operation) => runtime.withBrowser("box", async (s) => operation(new BoxClient(s.request, await s.cookie(BOX_URL, "sfcsrftoken"))));
}

export class BoxClient {
  constructor(private readonly fetch: FetchLike, private readonly csrf?: string) {}

  async hasSession(): Promise<boolean> {
    const res = await this.fetch(`${BOX_URL}/api2/account/info/`);
    if (res.status === 401 || res.status === 403) return false;
    if (!res.ok) throw new Error(`南大云盘会话检查返回 HTTP ${res.status}`);
    parse(z.object({ usage: z.number(), total: z.number() }), JSON.parse(await res.text()));
    return true;
  }

  async info() {
    const d = parse(z.object({ name: z.string(), usage: z.number(), total: z.number(), space_usage: z.string() }), await this.req("/api2/account/info/"));
    return { name: d.name, usedBytes: d.usage, totalBytes: d.total, usage: d.space_usage };
  }

  async repos() {
    return parse(z.array(repoSchema), await this.req("/api2/repos/"))
      .map((r) => ({ id: r.id, name: r.name, size: r.size, permission: r.permission, encrypted: r.encrypted, type: r.type }));
  }

  async createRepo(name: string) {
    name = requiredText(name, "资料库名称");
    const { repo_id } = parse(z.object({ repo_id: z.string() }), await this.req("/api2/repos/?from=web", "POST", { name }));
    const res = await this.findRepo(repo_id);
    verify(res.name === name, "资料库创建回读");
    return res;
  }

  async renameRepo(repoId: string, name: string) {
    name = requiredText(name, "资料库名称");
    await this.req(`/api2/repos/${id(repoId)}/?op=rename`, "POST", { repo_name: name });
    const res = await this.findRepo(repoId);
    verify(res.name === name, "资料库名称回读");
    return res;
  }

  async removeRepo(repoId: string) {
    await this.findRepo(repoId);
    await this.req(`/api/v2.1/repos/${id(repoId)}/`, "DELETE");
    verify(!(await this.repos()).some((r) => r.id === repoId), "资料库删除回读");
    return { repoId, removed: true };
  }

  async deletedRepos() {
    return parse(z.array(z.object({ repo_id: z.string(), repo_name: z.string(), del_time: z.string() })), await this.req("/api/v2.1/deleted-repos/"))
      .map((r) => ({ id: r.repo_id, name: r.repo_name, deleted: r.del_time }));
  }

  async restoreRepo(repoId: string) {
    await this.req("/api/v2.1/deleted-repos/", "POST", { repo_id: repoId });
    return this.findRepo(repoId);
  }

  async list(repoId: string, path = "/", recursive = false): Promise<BoxEntry[]> {
    path = boxPath(path);
    const params = new URLSearchParams({ p: path, ...(recursive ? { recursive: "1" } : {}) });
    return parse(z.array(entrySchema), await this.req(`/api2/repos/${id(repoId)}/dir/?${params}`)).map((e) => entry(e, repoId, e.parent_dir ?? path));
  }

  async scan(repoId?: string, path = "/") {
    const repos = repoId ? [await this.findRepo(repoId)] : await this.repos();
    const entries: BoxEntry[] = [], skipped = [];
    for (const r of repos) {
      if (r.encrypted && !repoId) { skipped.push({ repoId: r.id, reason: "encrypted" }); continue; }
      entries.push(...await this.list(r.id, path, true));
    }
    return {
      entries, files: entries.filter((e) => e.type === "file").length,
      directories: entries.filter((e) => e.type === "dir").length,
      bytes: entries.reduce((sum, e) => sum + (e.size ?? 0), 0), skipped,
    };
  }

  async search(query: string, repoId?: string, page = 1, pageSize = 25) {
    const params = new URLSearchParams({ q: requiredText(query, "搜索词"), page: String(page), per_page: String(pageSize) });
    if (repoId) params.set("search_repo", repoId);
    const d = parse(z.object({ total: z.number(), has_more: z.boolean(), results: z.array(z.object({
      repo_id: z.string(), repo_name: z.string(), name: z.string(), fullpath: z.string(), is_dir: z.boolean(), size: z.number().optional(),
    })) }), await this.req(`/api2/search/?${params}`));
    return { total: d.total, more: d.has_more, page, entries: d.results.map((e) => ({
      repoId: e.repo_id, repoName: e.repo_name, path: e.fullpath, name: e.name, type: e.is_dir ? "dir" : "file", size: e.size,
    })) };
  }

  async detail(repoId: string, path: string): Promise<BoxEntry> {
    path = boxPath(path);
    if (path === "/") return { id: repoId, repoId, path, name: (await this.findRepo(repoId)).name, type: "dir", size: undefined, modified: undefined, permission: undefined, starred: undefined, locked: undefined };
    const found = (await this.list(repoId, posix.dirname(path))).find((e) => e.path === path);
    if (!found) throw new AppError("NOT_FOUND", `南大云盘路径不存在：${path}`);
    return found;
  }

  async link(repoId: string, path: string) {
    const t = await this.detail(repoId, path);
    const params = new URLSearchParams({ repo_id: repoId, path: t.path, is_dir: String(t.type === "dir") });
    const { smart_link } = parse(z.object({ smart_link: z.string() }), await this.req(`/api/v2.1/smart-link/?${params}`));
    return { repoId, path: t.path, url: smart_link };
  }

  async docRead(repoId: string, path: string) {
    path = editorPath(path, ".sdoc", "在线文档");
    const s = await this.editorSession(repoId, path, "seadoc");
    const doc = parse(remoteDocSchema, await this.req(`${s.server}/api/v1/docs/${s.docUuid}/`, "GET", undefined, false, s.token));
    return { ...await this.link(repoId, path), docUuid: s.docUuid, version: doc.version, format_version: doc.format_version, elements: doc.elements };
  }

  async docCreate(repoId: string, path: string, content: DocumentContent) {
    return this.editorCreate(repoId, editorPath(path, ".sdoc", "在线文档"), "seadoc", async (s) => {
      const cur = parse(remoteDocSchema, await this.req(`${s.server}/api/v1/docs/${s.docUuid}/`, "GET", undefined, false, s.token));
      return this.writeDoc(repoId, editorPath(path, ".sdoc", "在线文档"), s, cur, content);
    });
  }

  async docUpdate(repoId: string, path: string, content: DocumentContent, base: DocumentSnapshot) {
    path = editorPath(path, ".sdoc", "在线文档");
    if (base.repoId !== repoId || base.path !== path) throw new AppError("INVALID_INPUT", "原文快照与更新目标不一致");
    const s = await this.editorSession(repoId, path, "seadoc");
    const cur = parse(remoteDocSchema, await this.req(`${s.server}/api/v1/docs/${s.docUuid}/`, "GET", undefined, false, s.token));
    if (base.docUuid !== s.docUuid || base.version !== cur.version || !isDeepStrictEqual(base.elements, cur.elements)) {
      throw new AppError("USER_ACTION_REQUIRED", "文档已在原文读取后发生变化，请重新读取并合并修改", {
        details: { repoId, path, docUuid: s.docUuid }, hint: "用 doc-read 保存新的原文，保留其他人的内容后重新提交",
      });
    }
    try { return await this.writeDoc(repoId, path, s, cur, content); }
    catch (error) { throw editorWriteError(error, repoId, path, "doc-read"); }
  }

  async whiteboardRead(repoId: string, path: string) {
    path = editorPath(path, ".exdraw", "云盘白板");
    const s = await this.editorSession(repoId, path, "exdraw");
    const board = parse(remoteBoardSchema, await this.req(`${s.server}/api/v1/exdraw/${s.docUuid}/`, "GET", undefined, false, s.token));
    return { ...await this.link(repoId, path), fileUuid: s.docUuid, version: board.version, elements: board.elements };
  }

  async whiteboardCreate(repoId: string, path: string, content: WhiteboardContent) {
    return this.editorCreate(repoId, editorPath(path, ".exdraw", "云盘白板"), "exdraw", async (s) => {
      const cur = parse(remoteBoardSchema, await this.req(`${s.server}/api/v1/exdraw/${s.docUuid}/`, "GET", undefined, false, s.token));
      return this.writeBoard(repoId, editorPath(path, ".exdraw", "云盘白板"), s, cur.version, content);
    });
  }

  async whiteboardUpdate(repoId: string, path: string, content: WhiteboardContent, base: WhiteboardSnapshot) {
    path = editorPath(path, ".exdraw", "云盘白板");
    if (base.repoId !== repoId || base.path !== path) throw new AppError("INVALID_INPUT", "原白板快照与更新目标不一致");
    const s = await this.editorSession(repoId, path, "exdraw");
    const cur = parse(remoteBoardSchema, await this.req(`${s.server}/api/v1/exdraw/${s.docUuid}/`, "GET", undefined, false, s.token));
    if (base.fileUuid !== s.docUuid || base.version !== cur.version || !isDeepStrictEqual(base.elements, cur.elements)) {
      throw new AppError("USER_ACTION_REQUIRED", "白板已发生变化，请重新读取并合并修改");
    }
    try { return await this.writeBoard(repoId, path, s, cur.version, content); }
    catch (error) { throw editorWriteError(error, repoId, path, "whiteboard-read"); }
  }

  async docEmbedWhiteboard(repoId: string, path: string, boardRepo: string, boardPath: string, base: DocumentSnapshot, after?: string) {
    const board = await this.whiteboardRead(boardRepo, boardPath);
    const link = new URL(board.url);
    link.searchParams.set("readonly", "true");
    link.searchParams.set("filetype", "Excalidraw");
    const elements = [...base.elements];
    const index = after ? elements.findIndex((e) => e.id === after) : elements.length - 1;
    if (index < 0) throw new AppError("INVALID_INPUT", "--after 须是原文中的块 id");
    elements.splice(index + 1, 0, {
      id: randomUUID(), type: "whiteboard", repo_id: boardRepo, title: posix.basename(board.path),
      file_path: board.path, link: link.href, children: [{ id: randomUUID(), text: "" }],
    });
    return this.docUpdate(repoId, path, { format_version: 4, elements }, base);
  }

  private async editorCreate<T>(repoId: string, path: string, kind: "seadoc" | "exdraw", write: (s: DocumentSession) => Promise<T>): Promise<T> {
    const isDoc = kind === "seadoc";
    const [label, readCmd, uuidKey] = isDoc ? ["文档", "doc-read", "doc_uuid"] as const : ["白板", "whiteboard-read", "file_uuid"] as const;
    if ((await this.list(repoId, posix.dirname(path))).some((e) => e.path === path)) {
      throw new AppError("INVALID_INPUT", `目标${label}已存在，请用 ${readCmd} 和 ${isDoc ? "doc-update" : "whiteboard-update"} 继续编辑`);
    }
    try {
      const created = parse(z.object({ repo_id: z.string(), parent_dir: z.string(), obj_name: z.string() }).passthrough(),
        await this.req(`/api/v2.1/repos/${id(repoId)}/file/?${new URLSearchParams({ p: path })}`, "POST", { operation: "create" }));
      const remoteUuid = z.string().uuid().parse(created[uuidKey]);
      verify(created.repo_id === repoId && created.parent_dir === posix.dirname(path), `${label}创建目标回读`);
      const createdPath = posix.join(created.parent_dir, fileName(created.obj_name));
      if (createdPath !== path) {
        path = createdPath;
        throw new AppError("USER_ACTION_REQUIRED", `云盘将本次新建${label}改名为 ${path}，请核对后继续编辑`);
      }
      const s = await this.editorSession(repoId, path, kind);
      verify(s.docUuid === remoteUuid, `${label}创建标识回读`);
      return await write(s);
    } catch (error) { throw editorWriteError(error, repoId, path, readCmd); }
  }

  private async editorSession(repoId: string, path: string, kind: "seadoc" | "exdraw"): Promise<DocumentSession> {
    const editorName = kind === "seadoc" ? "SeaDoc 文档" : "Excalidraw 白板";
    const page = await this.fetch(`${BOX_URL}/lib/${id(repoId)}/file${path.split("/").map(encodeURIComponent).join("/")}`, { redirect: "manual" });
    if (page.status === 302 || page.status === 401) throw new AppError("AUTH_EXPIRED", "南大云盘文档会话已过期", { authCommand: "njucli auth login box" });
    if (!page.ok) throw new AppError("REMOTE_UNAVAILABLE", `南大云盘文档页面返回 HTTP ${page.status}`);
    const html = await page.text();
    const docUuid = html.match(/\bdocUuid:\s*['"]([^'"]+)['"]/)?.[1];
    const serverUrl = html.match(kind === "seadoc" ? /\bseadocServerUrl:\s*['"]([^'"]+)['"]/ : /\bexcalidrawServerUrl:\s*['"]([^'"]+)['"]/)?.[1];
    if (!docUuid || !z.string().uuid().safeParse(docUuid).success || !serverUrl) throw new AppError("REMOTE_SCHEMA_CHANGED", `南大云盘页面缺少 ${editorName}标识或服务地址`);
    const server = transferUrl(serverUrl);
    if (server.search || server.hash) throw new AppError("REMOTE_SCHEMA_CHANGED", `${editorName}服务地址应为云盘站内路径`);
    const { access_token } = parse(z.object({ access_token: z.string().min(1) }),
      await this.req(`/api/v2.1/${kind}/access-token/${id(repoId)}/?${new URLSearchParams({ p: path })}`));
    return { docUuid, server: server.href.replace(/\/$/, ""), token: access_token };
  }

  private async storedEditorFile(kind: "seadoc" | "exdraw", s: DocumentSession): Promise<unknown> {
    const { download_link } = parse(z.object({ download_link: z.string() }),
      await this.req(`/api/v2.1/${kind}/download-link/${s.docUuid}/`, "GET", undefined, false, s.token));
    try {
      const res = await this.fetch(transferUrl(download_link), { redirect: "manual" });
      if (!res.ok) throw new Error();
      return JSON.parse(await res.text());
    } catch {
      // Temporary download URLs contain credentials and must not appear in transport errors.
      throw new AppError("REMOTE_UNAVAILABLE", "内容已提交，落盘内容读取失败");
    }
  }

  private async writeDoc(repoId: string, path: string, s: DocumentSession, cur: z.output<typeof remoteDocSchema>, content: DocumentContent) {
    const form = new FormData();
    form.set("file", new Blob([JSON.stringify({ ...cur, elements: content.elements })], { type: "application/json" }), "document.sdoc");
    parse(z.object({ success: z.literal(true) }), await this.req(`/api/v2.1/seadoc/upload-file/${s.docUuid}/`, "POST", form, false, s.token));
    verify(isDeepStrictEqual(parse(remoteDocSchema, await this.storedEditorFile("seadoc", s)).elements, content.elements), "文档落盘内容回读");
    parse(z.object({ success: z.literal(true) }), await this.req(`${s.server}/api/v1/docs/${s.docUuid}/replace/`, "POST", { doc_name: posix.basename(path) }, true, s.token));
    const res = parse(remoteDocSchema, await this.req(`${s.server}/api/v1/docs/${s.docUuid}/`, "GET", undefined, false, s.token));
    verify(sameDocElements(content.elements, res.elements), "编辑器正文回读");
    return { ...await this.link(repoId, path), docUuid: s.docUuid, version: res.version };
  }

  private async writeBoard(repoId: string, path: string, s: DocumentSession, version: number, content: WhiteboardContent) {
    const form = new FormData();
    form.set("doc_content", JSON.stringify({ version, elements: content.elements }));
    const res = parse(z.object({ success: z.literal(true), updated: z.boolean(), version: z.number().int().nonnegative() }),
      await this.req(`${s.server}/api/v1/exdraw/${s.docUuid}/`, "POST", form, false, s.token));
    if (!res.updated) throw new AppError("USER_ACTION_REQUIRED", "服务器上的白板版本已变化，请重新读取并合并修改");
    const cur = parse(remoteBoardSchema, await this.req(`${s.server}/api/v1/exdraw/${s.docUuid}/`, "GET", undefined, false, s.token));
    verify(cur.version === res.version && isDeepStrictEqual(cur.elements, content.elements), "白板编辑器回读");
    // The scene endpoint updates memory; the file endpoint persists the same accepted revision.
    const file = new FormData();
    file.set("file", new Blob([JSON.stringify(cur)], { type: "application/json" }), "whiteboard.exdraw");
    if (typeof cur.last_modify_user === "string") file.set("last_modify_user", cur.last_modify_user);
    parse(z.object({ success: z.literal(true) }), await this.req(`/api/v2.1/exdraw/upload-file/${s.docUuid}/`, "POST", file, false, s.token));
    const stored = parse(remoteBoardSchema, await this.storedEditorFile("exdraw", s));
    verify(stored.version === res.version && isDeepStrictEqual(stored.elements, content.elements), "白板落盘内容回读");
    const latest = parse(remoteBoardSchema, await this.req(`${s.server}/api/v1/exdraw/${s.docUuid}/`, "GET", undefined, false, s.token));
    verify(latest.version === res.version && isDeepStrictEqual(latest.elements, content.elements), "白板保存后版本回读");
    return { ...await this.link(repoId, path), fileUuid: s.docUuid, version: res.version };
  }

  async download(repoId: string, path: string, output: string) {
    const t = await this.detail(repoId, path);
    if (t.type === "file") return this.downloadFile(repoId, t, output);
    const entries = await this.list(repoId, t.path, true), root = resolve(output);
    await mkdir(root, { recursive: true });
    let bytes = 0, files = 0;
    for (const e of entries) {
      const rel = posix.relative(t.path, e.path);
      verify(rel !== ".." && !rel.startsWith("../") && !posix.isAbsolute(rel), "下载目录范围");
      const local = join(root, rel);
      if (e.type === "dir") await mkdir(local, { recursive: true });
      else { await mkdir(dirname(local), { recursive: true }); bytes += (await this.downloadFile(repoId, e, local)).bytes; files++; }
    }
    return { path: root, bytes, files };
  }

  async upload(repoId: string, localPath: string, parent = "/", replace = false): Promise<BoxEntry[]> {
    parent = boxPath(parent);
    const files: BoxEntry[] = [];
    const visit = async (local: string, remote: string): Promise<void> => {
      const meta = await lstat(local);
      if (meta.isDirectory()) {
        const dir = posix.join(remote, basename(local));
        const cur = (await this.list(repoId, remote)).find((e) => e.name === basename(local));
        if (!cur) await this.mkdir(repoId, dir);
        else verify(cur.type === "dir", "上传目录目标类型");
        for (const c of await readdir(local, { withFileTypes: true })) {
          if (c.isSymbolicLink()) throw new AppError("INVALID_INPUT", "上传目录中的符号链接需转换为普通文件");
          await visit(join(local, c.name), dir);
        }
        return;
      }
      if (!meta.isFile()) throw new AppError("INVALID_INPUT", "上传材料应为普通文件或目录");
      const content = await readFile(local);
      const url = transferUrl(parse(z.string(), await this.req(`/api2/repos/${id(repoId)}/upload-link/?${new URLSearchParams({ p: remote, from: "web" })}`)));
      url.searchParams.set("ret-json", "1");
      const body = new FormData();
      body.set("parent_dir", remote); body.set("replace", replace ? "1" : "0");
      body.set("file", new Blob([content]), basename(local));
      const uploaded = parse(z.array(z.object({ name: z.string(), id: z.string(), size: z.number() })), await this.req(url.href, "POST", body));
      verify(uploaded.length === 1, "上传文件响应");
      const saved = uploaded[0]!;
      const res = await this.detail(repoId, posix.join(remote, saved.name));
      verify(res.id === saved.id && res.size === content.length, "上传文件标识与大小回读");
      verify(Buffer.from(await this.downloadBytes(repoId, res.path)).equals(content), "上传文件字节回读");
      files.push(res);
    };
    await visit(resolve(localPath), parent);
    return files;
  }

  async mkdir(repoId: string, path: string) {
    path = boxPath(path);
    await this.req(`/api2/repos/${id(repoId)}/dir/?${new URLSearchParams({ p: path })}`, "POST", { operation: "mkdir", create_parents: "true" });
    const res = await this.detail(repoId, path);
    verify(res.type === "dir", "目录创建回读");
    return res;
  }

  async rename(repoId: string, path: string, name: string) {
    name = fileName(name);
    const t = await this.detail(repoId, path);
    verify(t.path !== "/", "重命名目标应为文件或子目录");
    const prefix = t.type === "dir" ? "/api2" : "/api/v2.1";
    await this.req(`${prefix}/repos/${id(repoId)}/${t.type}/?${new URLSearchParams({ p: t.path })}`, "POST", { operation: "rename", newname: name });
    return this.detail(repoId, posix.join(posix.dirname(t.path), name));
  }

  async remove(repoId: string, path: string) {
    const t = await this.detail(repoId, path);
    verify(t.path !== "/", "删除目标应为文件或子目录");
    await this.req(`/api/v2.1/repos/${id(repoId)}/${t.type}/?${new URLSearchParams({ p: t.path })}`, "DELETE");
    verify(!(await this.list(repoId, posix.dirname(t.path))).some((e) => e.path === t.path), "文件删除回读");
    return { repoId, path: t.path, removed: true };
  }

  copy = (repoId: string, path: string, destRepo: string, dest: string) => this.transfer("copy", repoId, path, destRepo, dest);
  move = (repoId: string, path: string, destRepo: string, dest: string) => this.transfer("move", repoId, path, destRepo, dest);

  async shares(repoId?: string, path?: string, page = 1, pageSize = 25) {
    const params = new URLSearchParams({ page: String(page), per_page: String(pageSize) });
    if (repoId) params.set("repo_id", repoId);
    if (path) params.set("path", boxPath(path));
    return parse(z.array(shareSchema), await this.req(`/api/v2.1/share-links/?${params}`)).map(share);
  }

  async share(repoId: string, path: string, options: BoxLinkOptions = {}) {
    const t = await this.detail(repoId, path), data = linkForm(t, options);
    data.permissions = JSON.stringify({ can_download: !options.previewOnly, can_edit: false, can_upload: false });
    const created = share(parse(shareSchema, await this.req("/api/v2.1/share-links/", "POST", data)));
    const res = share(parse(shareSchema, await this.req(`/api/v2.1/share-links/${id(created.id)}/`)));
    verify(res.id === created.id && res.repoId === repoId && boxPath(res.path) === t.path, "分享链接目标回读");
    verify(!options.password || res.protected, "分享链接密码设置回读");
    verify(res.permissions?.can_download === !options.previewOnly, "分享链接下载权限回读");
    return res;
  }

  async unshare(linkId: string) {
    const p = `/api/v2.1/share-links/${id(linkId)}/`;
    await this.req(p, "DELETE");
    verify((await this.fetch(`${BOX_URL}${p}`)).status === 404, "分享链接撤销回读");
    return { id: linkId, revoked: true };
  }

  async uploadLinks(repoId?: string, path?: string) {
    const params = new URLSearchParams();
    if (repoId) params.set("repo_id", repoId);
    if (path) params.set("path", boxPath(path));
    return parse(z.array(shareSchema), await this.req(`/api/v2.1/upload-links/?${params}`)).map(share);
  }

  async uploadLink(repoId: string, path: string, options: BoxLinkOptions = {}) {
    const t = await this.detail(repoId, path);
    verify(t.type === "dir", "上传链接目标应为目录");
    const created = share(parse(shareSchema, await this.req("/api/v2.1/upload-links/", "POST", linkForm(t, options))));
    const res = (await this.uploadLinks(repoId, t.path)).find((l) => l.id === created.id);
    verify(res?.repoId === repoId && boxPath(res.path) === t.path, "上传链接目标回读");
    verify(!options.password || res!.protected, "上传链接密码设置回读");
    return res!;
  }

  async revokeUploadLink(linkId: string) {
    const t = (await this.uploadLinks()).find((l) => l.id === linkId);
    if (!t) throw new AppError("NOT_FOUND", "上传链接不存在");
    await this.req(`/api/v2.1/upload-links/${id(linkId)}/`, "DELETE");
    verify(!(await this.uploadLinks(t.repoId, t.path)).some((l) => l.id === linkId), "上传链接撤销回读");
    return { id: linkId, revoked: true };
  }

  async starred() {
    return parse(z.object({ starred_item_list: z.array(z.object({ repo_id: z.string(), path: z.string(), obj_name: z.string(), is_dir: z.boolean() })) }),
      await this.req("/api/v2.1/starred-items/")).starred_item_list.map((e) => ({ repoId: e.repo_id, path: e.path, name: e.obj_name, type: e.is_dir ? "dir" : "file" }));
  }

  async star(repoId: string, path: string) {
    const t = await this.detail(repoId, path);
    await this.req("/api/v2.1/starred-items/", "POST", { repo_id: repoId, path: t.path });
    verify((await this.starred()).some((e) => e.repoId === repoId && boxPath(e.path) === t.path), "收藏回读");
    return { repoId, path: t.path, starred: true };
  }

  async unstar(repoId: string, path: string) {
    path = boxPath(path);
    await this.req(`/api/v2.1/starred-items/?${new URLSearchParams({ repo_id: repoId, path })}`, "DELETE");
    verify(!(await this.starred()).some((e) => e.repoId === repoId && boxPath(e.path) === path), "取消收藏回读");
    return { repoId, path, starred: false };
  }

  lock = (repoId: string, path: string) => this.setLock(repoId, path, true);
  unlock = (repoId: string, path: string) => this.setLock(repoId, path, false);

  async history(repoId: string, page = 1, pageSize = 25) {
    const d = parse(z.object({ more: z.boolean(), data: z.array(z.object({ commit_id: z.string(), time: z.string(), description: z.string() })) }),
      await this.req(`/api/v2.1/repos/${id(repoId)}/history/?${new URLSearchParams({ page: String(page), per_page: String(pageSize) })}`));
    return { more: d.more, page, entries: d.data.map((e) => ({ commitId: e.commit_id, time: e.time, description: e.description })) };
  }

  async trash(repoId: string, path = "/", cursor?: string) {
    const params = new URLSearchParams({ path: boxPath(path), ...(cursor ? { scan_stat: cursor } : {}) });
    const d = parse(z.object({ more: z.boolean(), scan_stat: z.string().nullable(), data: z.array(z.object({
      commit_id: z.string(), obj_id: z.string(), obj_name: z.string(), parent_dir: z.string(), is_dir: z.boolean(), size: z.number().optional(), deleted_time: z.string(),
    })) }), await this.req(`/api/v2.1/repos/${id(repoId)}/trash/?${params}`));
    return { more: d.more, cursor: d.scan_stat, entries: d.data.map((e) => ({
      commitId: e.commit_id, id: e.obj_id, path: posix.join(e.parent_dir, fileName(e.obj_name)),
      type: e.is_dir ? "dir" : "file", size: e.size, deleted: e.deleted_time,
    })) };
  }

  async restore(repoId: string, path: string, commitId: string, directory = false) {
    path = boxPath(path);
    await this.req(`/api2/repos/${id(repoId)}/${directory ? "dir" : "file"}/revert/`, "PUT", { p: path, commit_id: requiredText(commitId, "版本编号") });
    return this.detail(repoId, path);
  }

  groups = () => this.req("/api/v2.1/shareable-groups/").then((d) => parse(z.array(z.object({ id: z.number(), name: z.string() })), d));

  async collaborators(repoId: string, path = "/", type: BoxShareType = "user") {
    return parse(z.array(z.object({ user_email: z.string().optional(), user_name: z.string().optional(),
      group_id: z.number().optional(), group_name: z.string().optional(), permission: z.string() })),
      await this.req(`/api2/repos/${id(repoId)}/dir/shared_items/?${new URLSearchParams({ p: boxPath(path), share_type: type })}`));
  }

  async shareTo(repoId: string, path: string, type: BoxShareType, recipient: string, permission: BoxPermission = "r") {
    path = boxPath(path);
    await this.req(`/api2/repos/${id(repoId)}/dir/shared_items/?${new URLSearchParams({ p: path })}`, "PUT",
      { share_type: type, permission, [type === "user" ? "username" : "group_id"]: requiredText(recipient, "共享对象") });
    const res = (await this.collaborators(repoId, path, type)).find((e) => (type === "user" ? e.user_email : String(e.group_id)) === recipient);
    verify(res?.permission === permission, "成员共享权限回读");
    return res!;
  }

  async unshareTo(repoId: string, path: string, type: BoxShareType, recipient: string) {
    path = boxPath(path);
    const params = new URLSearchParams({ p: path, share_type: type, [type === "user" ? "username" : "group_id"]: recipient });
    await this.req(`/api2/repos/${id(repoId)}/dir/shared_items/?${params}`, "DELETE");
    verify(!(await this.collaborators(repoId, path, type)).some((e) => (type === "user" ? e.user_email : String(e.group_id)) === recipient), "成员共享撤销回读");
    return { repoId, path, type, recipient, revoked: true };
  }

  private async findRepo(repoId: string) {
    const res = (await this.repos()).find((r) => r.id === repoId);
    if (!res) throw new AppError("NOT_FOUND", "南大云盘资料库不存在");
    return res;
  }

  private async setLock(repoId: string, path: string, locked: boolean) {
    const t = await this.detail(repoId, path);
    verify(t.type === "file", "锁定目标应为文件");
    await this.req(`/api/v2.1/repos/${id(repoId)}/file/?${new URLSearchParams({ p: t.path })}`, "PUT", { operation: locked ? "lock" : "unlock" });
    const res = await this.detail(repoId, t.path);
    verify(res.locked === locked, "文件锁定状态回读");
    return res;
  }

  private async transfer(operation: "copy" | "move", repoId: string, path: string, destRepo: string, dest: string) {
    const t = await this.detail(repoId, path);
    verify(t.path !== "/", "复制移动目标应为文件或子目录");
    dest = boxPath(dest);
    verify((await this.detail(destRepo, dest)).type === "dir", "复制移动目标目录");
    const destPath = posix.join(dest, t.name);
    verify(!(await this.list(destRepo, dest)).some((e) => e.path === destPath), "目标目录应为空闲文件名");
    if (repoId === destRepo && t.type === "dir") verify(!destPath.startsWith(`${t.path}/`), "移动复制目录范围");
    const { task_id } = parse(z.object({ task_id: z.string().nullable().optional() }), await this.req(
      `/api/v2.1/repos/${repoId === destRepo ? "sync" : "async"}-batch-${operation}-item/`, "POST",
      { src_repo_id: repoId, src_parent_dir: posix.dirname(t.path), dst_repo_id: destRepo, dst_parent_dir: dest, src_dirents: [t.name] }, true));
    if (task_id) {
      const deadline = Date.now() + 180_000;
      while (true) {
        const p = parse(z.object({ failed: z.boolean(), successful: z.boolean(), canceled: z.boolean().optional() }),
          await this.req(`/api/v2.1/query-copy-move-progress/?${new URLSearchParams({ task_id })}`));
        verify(!p.failed && !p.canceled, "复制移动任务执行", { taskId: task_id });
        if (p.successful) break;
        verify(Date.now() < deadline, "复制移动任务等待超时", { taskId: task_id });
        await delay(1000);
      }
    }
    const res = await this.detail(destRepo, destPath);
    verify(res.type === t.type && res.size === t.size, "复制移动目标回读");
    if (operation === "move") verify(!(await this.list(repoId, posix.dirname(t.path))).some((e) => e.path === t.path), "移动来源回读");
    return res;
  }

  private async downloadBytes(repoId: string, path: string): Promise<Uint8Array> {
    const url = transferUrl(parse(z.string(), await this.req(`/api2/repos/${id(repoId)}/file/?${new URLSearchParams({ p: path, reuse: "1" })}`)));
    const res = await this.fetch(url);
    if (!res.ok) throw new Error(`南大云盘下载返回 HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  private async downloadFile(repoId: string, file: BoxEntry, output: string) {
    const content = await this.downloadBytes(repoId, file.path);
    verify(file.size === undefined || content.byteLength === file.size, "下载文件大小");
    return saveFile(output, content);
  }

  private async req(path: string, method = "GET", data?: Record<string, unknown> | FormData, json = false, token?: string): Promise<unknown> {
    const headers: Record<string, string> = { Accept: "application/json", Referer: `${BOX_URL}/` };
    if (token) headers.Authorization = `Token ${token}`;
    if (method !== "GET" && this.csrf) headers["X-CSRFToken"] = this.csrf;
    let body: string | FormData | undefined;
    if (data instanceof FormData) body = data;
    else if (data) {
      headers["Content-Type"] = json ? "application/json" : "application/x-www-form-urlencoded";
      body = json ? JSON.stringify(data) : new URLSearchParams(data as Record<string, string>).toString();
    }
    const res = await this.fetch(path.startsWith("https:") ? path : `${BOX_URL}${path}`, {
      method, headers, ...(body === undefined ? {} : { body }), redirect: "manual",
    }).catch(() => { throw new AppError("REMOTE_UNAVAILABLE", "南大云盘请求未完成，请读取目标状态后继续处理"); });
    if (res.status === 401 || (res.status === 302 && res.headers.get("location")?.includes("/accounts/login"))) {
      throw new AppError("AUTH_EXPIRED", "南大云盘会话已过期", { authCommand: "njucli auth login box" });
    }
    if (res.status === 404) throw new AppError("NOT_FOUND", "南大云盘目标不存在");
    // Legacy rename/mkdir endpoints return 301 and a JSON success string. Do not follow mutation redirects.
    if (!res.ok && res.status !== 301) throw new AppError("REMOTE_UNAVAILABLE", `南大云盘请求返回 HTTP ${res.status}`);
    const text = await res.text();
    if (!text && res.status === 204) return null;
    try { return JSON.parse(text); }
    catch { throw new AppError("REMOTE_SCHEMA_CHANGED", "南大云盘响应应为 JSON"); }
  }
}

function editorPath(value: string, ext: ".sdoc" | ".exdraw", label: string): string {
  const path = boxPath(value);
  if (!path.endsWith(ext)) throw new AppError("INVALID_INPUT", `${label}路径须以 ${ext} 结尾`);
  return path;
}
function sameDocElements(expected: DocumentContent["elements"], actual: DocumentContent["elements"]): boolean {
  if (isDeepStrictEqual(expected, actual)) return true;
  // SeaDoc appends an empty paragraph when the submitted document ends in a nonempty block.
  const last = actual.at(-1);
  return actual.length === expected.length + 1 && last?.type === "paragraph" &&
    last.children.length === 1 && last.children[0]?.text === "" && isDeepStrictEqual(expected, actual.slice(0, -1));
}
function editorWriteError(error: unknown, repoId: string, path: string, readCmd: string): AppError {
  return new AppError(error instanceof AppError ? error.code : "REMOTE_UNAVAILABLE",
    error instanceof AppError ? error.message : "南大云盘文档写入未完成", {
      details: { repoId, path }, cause: error,
      ...(error instanceof AppError && error.authCommand ? { authCommand: error.authCommand } : {}),
      hint: `先用 ${readCmd} 核对目标；创建或保存可能已完成，请按现有内容继续处理`,
    });
}
function boxPath(value: string): string {
  value = requiredText(value, "云盘路径");
  if (!value.startsWith("/") || /[\x00-\x1f\\]/.test(value) || value.split("/").includes("..")) throw new AppError("INVALID_INPUT", "云盘路径应从 / 开始并使用明确的目录名称");
  return posix.normalize(value).replace(/\/$/, "") || "/";
}
function fileName(value: string): string {
  if (!value || value === "." || value === ".." || /[/\\\x00-\x1f]/.test(value)) throw new AppError("INVALID_INPUT", "文件名应为单个有效名称");
  return value;
}
const id = (v: string) => encodeURIComponent(requiredText(v, "标识"));
const entry = (e: z.output<typeof entrySchema>, repoId: string, parent: string): BoxEntry => ({
  id: e.id, repoId, path: posix.join(boxPath(parent), fileName(e.name)), name: e.name, type: e.type,
  size: e.size, modified: e.mtime, permission: e.permission, starred: e.starred, locked: e.is_locked,
});
const share = (e: z.output<typeof shareSchema>) => ({
  id: e.token, url: e.link, repoId: e.repo_id, path: e.path, isDir: e.is_dir,
  expires: e.expire_date ?? e.expiration_time, expired: e.is_expired, protected: Boolean(e.password), permissions: e.permissions,
});
function linkForm(t: BoxEntry, options: BoxLinkOptions): Record<string, string> {
  const data: Record<string, string> = { repo_id: t.repoId, path: t.type === "dir" ? `${t.path.replace(/\/$/, "")}/` : t.path };
  if (options.password) data.password = options.password;
  if (options.expireDays) data.expiration_time = new Date(Date.now() + options.expireDays * 86_400_000).toISOString();
  return data;
}
function transferUrl(value: string): URL {
  const url = new URL(value);
  if (url.origin !== BOX_URL || url.username || url.password) throw new AppError("REMOTE_SCHEMA_CHANGED", "文件传输地址应属于南大云盘官方站点");
  return url;
}
function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const res = schema.safeParse(data);
  if (!res.success) throw new AppError("REMOTE_SCHEMA_CHANGED", "南大云盘响应字段发生变化");
  return res.data;
}
function verify(condition: boolean, message: string, details?: unknown): void {
  if (!condition) throw new AppError("REMOTE_UNAVAILABLE", `南大云盘${message}待核对`, { details });
}
