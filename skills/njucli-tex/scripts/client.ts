import { load } from "cheerio";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { request as httpsRequest } from "node:https";
import { basename, resolve } from "node:path";
import type { AccountRecord } from "../../../src/account/types.js";
import type { SkillRuntime } from "../../../src/app/runtime.js";
import { type BrowserSession, withBrowserSession } from "../../../src/auth/browser-session.js";
import type { AuthSessionDriver } from "../../../src/auth/types.js";
import { AppError } from "../../../src/core/errors.js";
import { saveFile } from "../../../src/core/fs.js";
import { isRecord, requiredText } from "../../../src/core/guards.js";
import type { FetchLike, FetchResponse } from "../../../src/core/types.js";

export const TEX_BASE_URL = "https://tex.nju.edu.cn";
const TEX_SOCKET_URL = "https://socket.tex.nju.edu.cn/socket.io/?EIO=4&transport=websocket";
const COMPILE_TIMEOUT_MS = 180_000;

export interface TexProject { projectKey: string; name: string; versionNo: string; url: string }
export type TexServices = ReturnType<typeof createTexServices>;

interface TexFileRow {
  fileKey: string;
  filePath: string;
  fileName: string;
  parentKey: string;
  isDir: boolean;
  fileType?: string;
  userKey?: string;
}

interface UploadTokenResult {
  url?: string;
  accessKeyId?: string;
  accessKeySecret?: string;
  stsToken?: string;
  region?: string;
  bucket?: string;
  endpoint?: string;
  uploadDomain?: string;
  forcePathStyle?: boolean;
}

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
    compile: (k: string, v: string, p: string, out: string) => run(async (c, s) => saveFile(out, await c.pdf(k, v, await c.compile(k, v, p, await s.cookieHeader(TEX_SOCKET_URL))))),
    upload: async (k: string, v: string, local: string) => {
      const path = resolve(local), content = await readFile(path);
      return run((c) => c.upload(k, v, basename(path), content));
    },
    write: (k: string, v: string, p: string, content: string) => run((c) => c.write(k, v, p, content)),
  };
}

export class TexClient {
  private cachedUserKey: string | undefined;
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

  async compile(projectKey: string, versionNo: string, path: string, cookieHeader: string): Promise<unknown> {
    const rows = await this.fileRows(projectKey, versionNo);
    const file = rows.find((i) => i.filePath === path && !i.isDir);
    if (!file) throw new AppError("NOT_FOUND", `TeX 文本文件不存在：${path}`);
    if (file.fileType !== "text/plain") throw new AppError("INVALID_INPUT", "TeX compile 只支持项目中的 text/plain 文件");
    const ownerKey = file.userKey ?? rows[0]?.userKey ?? await this.userKey();
    const requestId = randomUUID();
    const msg = await compileViaSocket(TEX_SOCKET_URL, cookieHeader, requestId, {
      ownerKey, projectKey, versionNo, filePath: file.filePath, fileKey: file.fileKey, line: 1, column: 1, mainFile: file.filePath,
    });
    if (msg.isCurrentTaskResult === false) throw new Error("TeX 编译未取得本次任务结果，不重复提交");
    return texResult(msg);
  }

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

  async upload(projectKey: string, versionNo: string, name: string, content: Uint8Array) {
    if (name.startsWith(".")) throw new AppError("INVALID_INPUT", "TeX 网站不支持上传隐藏文件");
    if (content.byteLength >= 50 * 1024 * 1024) throw new AppError("INVALID_INPUT", "TeX 上传文件必须小于 50 MiB");
    const rows = await this.fileRows(projectKey, versionNo);
    const existing = rows.find((f) => f.filePath === name);
    if (existing?.isDir) throw new AppError("INVALID_INPUT", "TeX 根目录存在同名目录，不能用文件替换目录");
    const userKey = await this.userKey();
    const ownerKey = rows[0]?.userKey ?? userKey;
    await this.putProjectFile({ userKey, ownerKey, projectKey, versionNo, parentKey: "0", fileName: name, bytes: content, overwrite: existing !== undefined });
    return this.verifyUpload(projectKey, versionNo, name, content);
  }

  async write(projectKey: string, versionNo: string, path: string, content: string) {
    const rows = await this.fileRows(projectKey, versionNo);
    const file = rows.find((i) => i.filePath === path && !i.isDir);
    if (!file) throw new AppError("NOT_FOUND", `TeX 文本文件不存在：${path}`);
    if (file.fileType !== "text/plain") throw new AppError("INVALID_INPUT", "TeX write 只支持项目中的 text/plain 文件");
    const text = content.replaceAll("\r\n", "\n"), bytes = Buffer.from(text, "utf8");
    const userKey = await this.userKey();
    const ownerKey = file.userKey ?? rows[0]?.userKey ?? userKey;
    const registered = await this.putProjectFile({ userKey, ownerKey, projectKey, versionNo, parentKey: file.parentKey, fileName: file.fileName, bytes, overwrite: true });
    if (await this.read(projectKey, versionNo, registered.fileKey || file.fileKey) !== text) {
      throw new Error("TeX 正文写入已提交，但回读正文不一致；请读取文件确认，不要重复写入");
    }
    return { path, bytes: bytes.byteLength };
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

  private async userKey(): Promise<string> {
    if (this.cachedUserKey) return this.cachedUserKey;
    const { userKey } = await texRequest<{ userKey: string }>(this.fetch, "/api/user/info");
    if (!userKey) throw new Error("TeX 用户信息缺少 userKey");
    this.cachedUserKey = userKey;
    return userKey;
  }

  private async putProjectFile(p: {
    userKey: string;
    ownerKey: string;
    projectKey: string;
    versionNo: string;
    parentKey: string;
    fileName: string;
    bytes: Uint8Array;
    overwrite: boolean;
  }): Promise<{ fileKey: string }> {
    const key = `${p.userKey}/${randomUUID()}`;
    const token = await texRequest<UploadTokenResult>(this.fetch, `/api/user/uploadToken?${new URLSearchParams({ folder: p.userKey, key })}`);
    await uploadObjectBytes(this.fetch, token, key, p.bytes);
    return texRequest<{ fileKey: string }>(this.fetch, "/api/project/file", {
      method: "POST",
      body: JSON.stringify({
        addType: "upload",
        ownerKey: p.ownerKey,
        projectKey: p.projectKey,
        versionNo: p.versionNo,
        isDir: false,
        parentKey: p.parentKey,
        fileName: p.fileName,
        key,
        overwrite: p.overwrite,
      }),
    });
  }

  private fileRes = (projectKey: string, versionNo: string, fileKey: string) =>
    texResponse(this.fetch, `/api/project/file?${new URLSearchParams({ projectKey, versionNo, fileKey })}`, { headers: { accept: "application/octet-stream" } });
  private fileRows = (projectKey: string, versionNo: string) =>
    texRequest<TexFileRow[]>(this.fetch, `/api/project/files?${new URLSearchParams({ projectKey, versionNo })}`);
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

const sha256Hex = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const hmacSha256 = (key: Buffer | string, data: string) => createHmac("sha256", key).update(data).digest();

async function uploadObjectBytes(fetch: FetchLike, token: UploadTokenResult, key: string, body: Uint8Array): Promise<void> {
  const contentType = "application/octet-stream";
  if (token.url) {
    const res = await fetch(token.url, { method: "PUT", body: Buffer.from(body) });
    if (!res.ok) throw new Error(`TeX 文件上传返回 HTTP ${res.status}`);
    return;
  }
  if (!token.endpoint || !token.bucket || !token.region || !token.accessKeyId || !token.accessKeySecret || !token.stsToken) {
    throw new Error("TeX 上传凭据字段不完整");
  }
  const endpoint = new URL(token.endpoint);
  const encodedKey = key.split("/").map(encodeURIComponent).join("/");
  const canonicalHost = token.forcePathStyle ? endpoint.host : `${token.bucket}.${endpoint.host}`;
  const canonicalPath = token.forcePathStyle ? `/${token.bucket}/${encodedKey}` : `/${encodedKey}`;
  const targetUrl = `${endpoint.protocol}//${token.uploadDomain || canonicalHost}${canonicalPath}`;

  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body);
  const signedHeaders = "content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token";
  const canonicalHeaders =
    `content-type:${contentType}\n` +
    `host:${canonicalHost}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n` +
    `x-amz-security-token:${token.stsToken}\n`;
  const canonicalRequest = ["PUT", canonicalPath, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/${token.region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const kSigning = hmacSha256(hmacSha256(hmacSha256(hmacSha256(`AWS4${token.accessKeySecret}`, dateStamp), token.region), "s3"), "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");

  const res = await fetch(targetUrl, {
    method: "PUT",
    headers: {
      "content-type": contentType,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      "x-amz-security-token": token.stsToken,
      authorization: `AWS4-HMAC-SHA256 Credential=${token.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    body: Buffer.from(body),
  });
  if (!res.ok) throw new Error(`TeX 对象存储上传返回 HTTP ${res.status}`);
}

function wsFrame(opcode: number, payload: string | Buffer): Buffer {
  const data = typeof payload === "string" ? Buffer.from(payload, "utf8") : payload;
  const mask = randomBytes(4), len = data.length;
  const head = len < 126
    ? Buffer.from([0x80 | opcode, 0x80 | len])
    : len < 65536
      ? Buffer.from([0x80 | opcode, 0x80 | 126, len >> 8, len & 0xff])
      : Buffer.from([0x80 | opcode, 0x80 | 127, 0, 0, 0, 0, (len >>> 24) & 0xff, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff]);
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = data[i]! ^ mask[i & 3]!;
  return Buffer.concat([head, mask, masked]);
}

function compileViaSocket(
  socketUrl: string,
  cookieHeader: string,
  requestId: string,
  data: { ownerKey: string; projectKey: string; versionNo: string; filePath: string; fileKey: string; line: number; column: number; mainFile: string },
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const u = new URL(socketUrl);
    let settled = false;
    const req = httpsRequest({
      hostname: u.hostname,
      port: u.port || 443,
      path: `${u.pathname}${u.search}`,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
        "Sec-WebSocket-Version": "13",
        Origin: TEX_BASE_URL,
        Cookie: cookieHeader,
      },
    });
    const finish = (err: Error | null, value?: Record<string, unknown>, socket?: { end: () => void; write: (b: Buffer) => boolean }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (socket) {
        try { socket.write(wsFrame(0x8, Buffer.alloc(0))); } catch { /* Socket already closed. */ }
        socket.end();
      }
      if (err) reject(err);
      else resolve(value!);
    };
    const timer = setTimeout(() => {
      req.destroy();
      finish(new Error("TeX 编译等待超时，请稍后运行 tex log 核对状态"));
    }, COMPILE_TIMEOUT_MS);

    req.on("upgrade", (_res, socket, head) => {
      let buf = head, fragOp = 0, fragParts: Buffer[] = [];
      const send = (text: string) => socket.write(wsFrame(0x1, text));
      const handleText = (msg: string) => {
        if (msg.startsWith("0")) { send("40"); return; }
        if (msg === "2") { send("3"); return; }
        if (msg.startsWith("40")) {
          send(`42${JSON.stringify(["request", { request: { requestId: randomUUID(), action: "post:/api/project/joinRoom" }, data: { projectKey: data.projectKey, versionNo: data.versionNo } }])}`);
          send(`42${JSON.stringify(["request", { request: { requestId, action: "get:/api/project/compile" }, data }])}`);
          return;
        }
        if (msg.startsWith("42[")) {
          const [name, val] = JSON.parse(msg.slice(2)) as [string, unknown];
          if (name === "response" && isRecord(val) && val.requestId === requestId) finish(null, val, socket);
        }
      };
      const pump = () => {
        while (buf.length >= 2) {
          const b0 = buf[0]!, b1 = buf[1]!, fin = (b0 & 0x80) !== 0, op = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
          let len = b1 & 0x7f, off = 2;
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
          else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
          const maskLen = masked ? 4 : 0;
          if (buf.length < off + maskLen + len) return;
          const payload = Buffer.from(buf.subarray(off + maskLen, off + maskLen + len));
          if (masked) { const m = buf.subarray(off, off + 4); for (let i = 0; i < len; i++) payload[i] = payload[i]! ^ m[i & 3]!; }
          buf = buf.subarray(off + maskLen + len);
          if (op === 0x9) { socket.write(wsFrame(0xA, payload)); continue; }
          if (op === 0x8) { finish(new Error("TeX 编译连接已关闭，未取得本次结果"), undefined, socket); return; }
          if (op === 0xA) continue;
          if (op !== 0) { fragOp = op; fragParts = [payload]; } else fragParts.push(payload);
          if (fin) {
            const full = Buffer.concat(fragParts);
            fragParts = [];
            if (fragOp === 0x1) handleText(full.toString("utf8"));
          }
        }
      };
      socket.on("data", (chunk: Buffer) => { buf = Buffer.concat([buf, chunk]); pump(); });
      socket.on("error", (err) => finish(err, undefined, socket));
      socket.on("close", () => finish(new Error("TeX 编译连接提前断开，请查询状态确认"), undefined, socket));
      pump();
    });
    req.on("response", (res) => finish(new Error(`TeX 编译 Socket 握手返回 HTTP ${res.statusCode}`)));
    req.on("error", (err) => finish(err));
    req.end();
  });
}
