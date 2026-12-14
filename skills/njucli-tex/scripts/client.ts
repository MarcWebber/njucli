import { load } from "cheerio";
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Page } from "playwright-core";
import { z } from "zod";
import type { AccountRecord } from "../../../src/account/types.js";
import type { SkillRuntime } from "../../../src/app/runtime.js";
import { type BrowserSession, withBrowserSession } from "../../../src/auth/browser-session.js";
import type { AuthSessionDriver } from "../../../src/auth/types.js";
import { AppError } from "../../../src/core/errors.js";
import { saveFile } from "../../../src/core/fs.js";
import { isRecord, requiredText } from "../../../src/core/guards.js";
import type { FetchLike, FetchResponse } from "../../../src/core/types.js";

export const TEX_BASE_URL = "https://tex.nju.edu.cn";
export interface TexProject { projectKey: string; name: string; versionNo: string; url: string }
export type TexServices = ReturnType<typeof createTexServices>;

async function hasSession(s: BrowserSession): Promise<boolean> {
  try { await texRequest(s.request, "/api/user/info"); return true; }
  catch (err) { if (err instanceof AppError && err.code === "AUTH_REQUIRED") return false; throw err; }
}
async function restoreTexSession(s: BrowserSession, authorize = false): Promise<boolean> {
  if (await hasSession(s)) return true;
  const res = await s.request(`${TEX_BASE_URL}/oauth/login`);
  if (!res.ok) throw new Error(`TeX 登录恢复返回 HTTP ${res.status}`);
  const url = new URL(res.url);
  if (authorize && url.hostname === "authserver.nju.edu.cn" && url.pathname === "/authserver/oauth2.0/authorize") {
    if (load(await res.text())('.oauth-form input[type="hidden"][name="scope"][value="user_profile"]').length) {
      const granted = await s.request(url.href, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ scope: "user_profile" }).toString() });
      if (!granted.ok) throw new Error(`TeX 授权返回 HTTP ${granted.status}`);
    }
  }
  return hasSession(s);
}
export const texSessionDriver: AuthSessionDriver = {
  login: (a: AccountRecord) => withBrowserSession(a, false, async (s) => {
    if (await restoreTexSession(s, true)) return true;
    await s.login(`${TEX_BASE_URL}/oauth/login`, (u) => u.origin === TEX_BASE_URL && u.pathname === "/console");
    return hasSession(s);
  }),
  probe: (a: AccountRecord) => withBrowserSession(a, true, (s) => restoreTexSession(s)),
};

export function createTexServices({ withBrowser }: SkillRuntime) {
  const run = <T>(op: (c: TexClient, s: BrowserSession) => Promise<T>) =>
    withBrowser("tex", (s) => op(new TexClient(s.request), s));
  return {
    run,
    download: async (k: string, v: string, p: string) => saveFile(p, await run((c) => c.download(k, v))),
    pdf: async (k: string, v: string, out: string) => saveFile(out, await run(async (c) => c.pdf(k, v, await c.compileResult(k, v)))),
    compile: (k: string, v: string, p: string, out: string) => run(async (c, s) => saveFile(out, await c.pdf(k, v, await compileTexFile(c, await s.page(), k, v, p)))),
    upload: async (k: string, v: string, local: string) => {
      const path = resolve(local), content = await readFile(path);
      return run(async (c, s) => uploadTexFile(c, await s.page(), k, v, basename(path), content));
    },
    write: (k: string, v: string, p: string, content: string) => run(async (c, s) => writeTexFile(c, await s.page(), k, v, p, content)),
  };
}

export class TexClient {
  constructor(private readonly fetch: FetchLike) {}

  async templates(page = 1) {
    const res = await texResponse(this.fetch, `/zh/template?page=${page}`, { headers: { accept: "text/html" } }), $ = load(await res.text());
    if ($("h1").text().trim() !== "LaTeX 模板") throw new Error("TeX 未返回模板目录页面");
    return {
      items: $('a[href^="/zh/template/"]').has("h2").map((_, i) => ({ key: $(i).attr("href")!.slice("/zh/template/".length), name: $(i).find("h2").text().trim() })).get(),
      hasMore: $(`a[href="/zh/template?page=${page + 1}"]`).length > 0,
    };
  }

  async projects(query?: string, page = 1) {
    const params = new URLSearchParams({ page: String(page), projectName: query?.trim() ?? "", sortBy: "updateAt", getType: "all" });
    const res = await texRequest<{ list: Array<{ projectKey: string; projectName: string; selectedVersion: { versionNo: string } }>; pinnedList: Array<{ projectKey: string; projectName: string; selectedVersion: { versionNo: string } }>; hasMore: boolean }>(this.fetch, `/api/project?${params}`);
    const items = new Map<string, TexProject>();
    for (const r of [...res.list, ...res.pinnedList]) {
      const versionNo = r.selectedVersion.versionNo;
      if (!items.has(r.projectKey)) items.set(r.projectKey, { projectKey: r.projectKey, name: r.projectName, versionNo, url: `${TEX_BASE_URL}/project/user/${encodeURIComponent(r.projectKey)}/${encodeURIComponent(versionNo)}` });
    }
    return { items: [...items.values()], hasMore: res.hasMore };
  }

  async create(nameInput: string) {
    const name = requiredText(nameInput, "项目名称");
    const { projectKey } = await texRequest<{ projectKey: string }>(this.fetch, "/api/project", { method: "POST", body: JSON.stringify({ projectName: name }) });
    return this.readback(projectKey, name);
  }
  async rename(projectKey: string, nameInput: string) {
    const name = requiredText(nameInput, "项目名称");
    await texRequest(this.fetch, "/api/project/rename", { method: "PUT", body: JSON.stringify({ projectKey, projectName: name }) });
    return this.readback(projectKey, name);
  }
  async createFromTemplate(templateKey: string) {
    const created = await texRequest<{ projectKey: string; versionNo: string }>(this.fetch, "/api/project/byTemplate", { method: "POST", body: JSON.stringify({ key: templateKey, isGuide: false }) });
    return this.readback(created.projectKey, undefined, created.versionNo);
  }

  async download(projectKey: string, versionNo: string): Promise<Uint8Array> {
    const res = await texResponse(this.fetch, `/api/project/download?${new URLSearchParams({ projectKey, versionNo })}`, { headers: { accept: "application/zip" } });
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || !((bytes[2] === 3 && bytes[3] === 4) || (bytes[2] === 5 && bytes[3] === 6))) throw new Error("TeX 未返回 ZIP 项目源码，未保存文件");
    return bytes;
  }

  compileResult = (projectKey: string, versionNo: string) => texRequest(this.fetch, `/api/project/compileResult/pdf?${new URLSearchParams({ projectKey, versionNo })}`);
  log = async (projectKey: string, versionNo: string) => this.resultLog(await this.compileResult(projectKey, versionNo));

  async pdf(projectKey: string, versionNo: string, result: unknown): Promise<Uint8Array> {
    const log = await this.resultLog(result);
    const errors = log.split(/\r?\n/).filter((l) => /^(?!.*ignored error)(?:(.*):(\d+):|!)(?:\s?(.+) [Ee]rror:)? (.+?)$/.test(l) || l === "No pages of output.");
    if (errors.length) throw new AppError("REMOTE_UNAVAILABLE", "TeX 编译失败，未下载旧 PDF", { details: { errors } });
    if (!(result as { pdfUrl?: string }).pdfUrl) throw new Error("TeX 编译结果没有 PDF");
    const res = await texResponse(this.fetch, `/api/project/pdf/download?${new URLSearchParams({ projectKey, versionNo })}`, { headers: { accept: "application/pdf" } });
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") throw new Error("TeX 未返回 PDF，请先编译项目");
    return bytes;
  }

  private async resultLog(result: unknown): Promise<string> {
    const res = await this.fetch((result as { logUrl: string }).logUrl, { headers: { accept: "text/plain" } });
    if (!res.ok) throw new Error(`TeX 日志 HTTP ${res.status}`);
    if (res.headers.get("content-type")?.split(";")[0]?.trim() !== "text/plain") throw new Error("TeX 未返回编译日志原文");
    return res.text();
  }

  files = async (k: string, v: string) => (await this.fileRows(k, v)).map((f) => ({ fileKey: f.fileKey, path: f.filePath, isDir: f.isDir }));

  async verifyUpload(projectKey: string, versionNo: string, path: string, bytes: Uint8Array) {
    const file = (await this.files(projectKey, versionNo)).find((i) => i.path === path && !i.isDir);
    if (!file) throw new Error("TeX 上传已提交，但文件列表未读回目标；请查询状态，不要重复上传");
    const saved = Buffer.from(await (await this.fileRes(projectKey, versionNo, file.fileKey)).arrayBuffer());
    if (!saved.equals(bytes)) throw new Error("TeX 上传已提交，但远端文件与本地内容不一致；请查询状态，不要重复上传");
    return { fileKey: file.fileKey, path: file.path, bytes: saved.byteLength };
  }

  async read(projectKey: string, versionNo: string, fileKey: string): Promise<string> {
    const file = (await this.fileRows(projectKey, versionNo)).find((i) => i.fileKey === fileKey);
    if (!file) throw new AppError("NOT_FOUND", "项目中没有该文件");
    if (file.isDir || file.fileType !== "text/plain") throw new AppError("INVALID_INPUT", "TeX read 只支持项目中的 text/plain 文件");
    const res = await this.fileRes(projectKey, versionNo, fileKey), type = res.headers.get("content-type")?.split(";")[0]?.trim();
    if (type !== "application/octet-stream" && type !== "text/plain") throw new Error("TeX 未返回项目文件，未读取正文");
    return new TextDecoder("utf-8", { fatal: true }).decode(await res.arrayBuffer());
  }

  private fileRes = (projectKey: string, versionNo: string, fileKey: string) =>
    texResponse(this.fetch, `/api/project/file?${new URLSearchParams({ projectKey, versionNo, fileKey })}`, { headers: { accept: "application/octet-stream" } });
  private fileRows = (projectKey: string, versionNo: string) =>
    texRequest<Array<{ fileKey: string; filePath: string; isDir: boolean; fileType?: string }>>(this.fetch, `/api/project/files?${new URLSearchParams({ projectKey, versionNo })}`);
  private async readback(projectKey: string, name?: string, versionNo?: string): Promise<TexProject> {
    const project = (await this.projects(name)).items.find((i) => i.projectKey === projectKey && (!name || i.name === name) && (!versionNo || i.versionNo === versionNo));
    if (!project) throw new Error("TeX 写请求已提交，但列表未读回对应项目；请查询状态，不要重复提交");
    return project;
  }
}

export async function texRequest<T = unknown>(fetch: FetchLike, path: string, init?: RequestInit): Promise<T> {
  const res = await texResponse(fetch, path, init);
  if (res.headers.get("content-type")?.includes("text/html")) throw new AppError("USER_ACTION_REQUIRED", "TeX 返回浏览器验证页面，未取得接口数据");
  return texResult<T>(JSON.parse(await res.text()));
}
function texResult<T = unknown>(value: unknown): T {
  const { status: { code }, result } = value as { status: { code: number }; result: T };
  if (code === 1003) throw new AppError("AUTH_REQUIRED", "TeX 登录态失效", { authCommand: "njucli auth login tex" });
  if (code === 1010) throw new AppError("USER_ACTION_REQUIRED", "TeX 要求二次身份验证", { authCommand: "njucli auth login tex" });
  if (code !== 1) throw new Error(`TeX 接口返回错误码 ${code}`);
  return result;
}
async function texResponse(fetch: FetchLike, path: string, init: RequestInit = {}): Promise<FetchResponse> {
  const headers = new Headers({ accept: "application/json", referer: `${TEX_BASE_URL}/console` });
  if (init.body !== undefined) headers.set("content-type", "application/json;charset=utf-8");
  new Headers(init.headers).forEach((v, n) => headers.set(n, v));
  const res = await fetch(new URL(path, TEX_BASE_URL), { ...init, headers, redirect: (init.method ?? "GET").toUpperCase() === "GET" ? "follow" : "manual" });
  if (!res.ok) throw new Error(`TeX HTTP ${res.status}`);
  return res;
}

async function writeTexFile(client: TexClient, page: Page, projectKey: string, versionNo: string, path: string, content: string) {
  const { file, editor } = await openEditor(client, page, projectKey, versionNo, path), text = content.replaceAll("\r\n", "\n");
  await editor.fill(text);
  const deadline = Date.now() + 20_000;
  do {
    if (await client.read(projectKey, versionNo, file.fileKey) === text) return { path, bytes: Buffer.byteLength(text, "utf8") };
    await delay(1_000);
  } while (Date.now() < deadline);
  throw new Error("TeX 编辑已发送，但等待保存超时，尚未读回相同正文；请读取文件确认，不要重复写入");
}

async function uploadTexFile(client: TexClient, page: Page, projectKey: string, versionNo: string, name: string, content: Buffer) {
  if (name.startsWith(".")) throw new AppError("INVALID_INPUT", "TeX 网站不支持上传隐藏文件");
  if (content.byteLength >= 50 * 1024 * 1024) throw new AppError("INVALID_INPUT", "TeX 上传文件必须小于 50 MiB");
  const existing = (await client.files(projectKey, versionNo)).find((f) => f.path === name);
  if (existing?.isDir) throw new AppError("INVALID_INPUT", "TeX 根目录存在同名目录，不能用文件替换目录");
  await openProject(page, projectKey, versionNo);
  await page.locator(".explorer-header .icon-upload").click();
  const dialog = page.getByRole("dialog", { name: "上传文件", exact: true });
  await dialog.waitFor({ state: "visible" });
  if ((await dialog.locator(".ant-select-selection-item").innerText()).trim() !== "/") throw new Error("TeX 上传目标不是项目根目录，未上传");
  const registered = page.waitForResponse((res) => {
    const req = res.request(), u = new URL(res.url());
    if (u.origin !== TEX_BASE_URL || u.pathname !== "/api/project/file" || req.method() !== "POST") return false;
    const b: unknown = req.postDataJSON();
    return isRecord(b) && b.projectKey === projectKey && b.versionNo === versionNo && b.addType === "upload" && b.isDir === false && b.parentKey === "0" && b.fileName === name && b.overwrite === (existing !== undefined);
  }, { timeout: 60_000 });
  const [res] = await Promise.all([registered, (async () => {
    await dialog.locator('input[type="file"][multiple]').setInputFiles({ name, mimeType: "application/octet-stream", buffer: content });
    if (existing) await dialog.locator(".upload-list").getByRole("button", { name: "覆盖", exact: true }).click();
  })()]);
  if (!res.ok()) throw new Error(`TeX 上传登记 HTTP ${res.status()}；请查询状态，不要重复上传`);
  texResult(await res.json());
  return client.verifyUpload(projectKey, versionNo, name, content);
}

async function compileTexFile(client: TexClient, page: Page, projectKey: string, versionNo: string, path: string): Promise<unknown> {
  const conn = page.waitForEvent("websocket", { predicate: (s) => new URL(s.url()).pathname === "/socket.io/", timeout: 30_000 });
  const [, socket] = await Promise.all([openEditor(client, page, projectKey, versionNo, path), conn]);
  const compile = page.locator(".project-menu .icon-compile");
  await compile.waitFor({ state: "visible", timeout: 60_000 });
  let reqId: string | undefined;
  const sent = socket.waitForEvent("framesent", { timeout: 60_000, predicate: ({ payload }) => {
    const m = sockMsg(payload, "request");
    if (!isRecord(m?.request) || !isRecord(m.data) || m.request.action !== "get:/api/project/compile" || m.data.projectKey !== projectKey || m.data.versionNo !== versionNo) return false;
    reqId = z.string().min(1).parse(m.request.requestId);
    return true;
  } });
  const recv = socket.waitForEvent("framereceived", { timeout: 60_000, predicate: ({ payload }) => reqId !== undefined && sockMsg(payload, "response")?.requestId === reqId });
  const [, frame] = await Promise.all([sent, recv, compile.click()]);
  const msg = sockMsg(frame.payload, "response");
  if (msg?.isCurrentTaskResult === false) throw new Error("TeX 编译未取得本次任务结果，不重复提交");
  return texResult(msg);
}
function sockMsg(payload: string | Buffer, event: string): Record<string, unknown> | undefined {
  if (typeof payload !== "string" || !payload.startsWith("42[")) return undefined;
  const [name, val] = JSON.parse(payload.slice(2)) as [string, unknown];
  return name === event && isRecord(val) ? val : undefined;
}
async function openEditor(client: TexClient, page: Page, projectKey: string, versionNo: string, path: string) {
  const file = (await client.files(projectKey, versionNo)).find((i) => i.path === path && !i.isDir);
  if (!file) throw new AppError("NOT_FOUND", `TeX 文本文件不存在：${path}`);
  await client.read(projectKey, versionNo, file.fileKey);
  await openProject(page, projectKey, versionNo);
  const tree = page.locator(".project-directory"), parts = path.split("/");
  for (let d = 1; d < parts.length; d++) {
    if (!await tree.getByTitle(parts.slice(0, d + 1).join("/"), { exact: true }).isVisible()) await tree.getByTitle(parts.slice(0, d).join("/"), { exact: true }).click();
  }
  await tree.getByTitle(path, { exact: true }).click();
  await page.getByText("正在加载文件...", { exact: true }).waitFor({ state: "hidden" });
  await page.locator(".project-directory .node-loading").waitFor({ state: "hidden" });
  await page.waitForFunction((exp: string) => Array.from(document.querySelectorAll(".editor-footer-path-item")).slice(0, exp.split("/").length).map((p) => p.textContent).join("/") === exp, path);
  const editor = page.locator('.cm-content[contenteditable="true"]');
  await editor.waitFor({ state: "visible" });
  if (await page.locator(".project-info-item.sync-btn").isVisible()) throw new AppError("USER_ACTION_REQUIRED", "该项目使用手动提交模式，请先在官方编辑器切回自动同步；尚未修改正文");
  return { file, editor };
}
async function openProject(page: Page, projectKey: string, versionNo: string) {
  await page.goto(`${TEX_BASE_URL}/project/user/${encodeURIComponent(projectKey)}/${encodeURIComponent(versionNo)}`, { waitUntil: "domcontentloaded" });
  await page.locator(".project-directory").waitFor({ state: "visible" });
  await page.getByText("正在加载文件...", { exact: true }).waitFor({ state: "hidden" });
}
