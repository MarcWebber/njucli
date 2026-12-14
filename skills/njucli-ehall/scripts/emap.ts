import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { z } from "zod";
import { AppError } from "../../../src/core/errors.js";
import type { FetchLike, FetchResponse } from "../../../src/core/types.js";

const ALLOWED_ATTACHMENT_EXTS = new Set([".doc", ".jpg", ".png", ".jpeg", ".bmp", ".docx", ".zip", ".rar", ".pdf", ".xls", ".xlsx", ".txt"]);

export type Row = Record<string, unknown>;
export const rowSchema = z.record(z.string(), z.unknown());

export const text = (row: Row, key: string): string => {
  const v = row[key];
  return v === null || v === undefined ? "" : String(v);
};

export const field = (row: Row | undefined, key: string): string | null => {
  const v = row?.[key];
  if (v === null || v === undefined || v === "") return null;
  return String(v).trim() || null;
};

export function required(row: Row | undefined, key: string, label = "EHall"): string {
  const v = row ? text(row, key) : "";
  if (!v) throw new AppError("REMOTE_SCHEMA_CHANGED", `${label}响应缺少 ${key}`);
  return v;
}

export async function ehallFetch(
  fetch: FetchLike,
  url: string | URL,
  init: RequestInit | undefined,
  label: string,
  authCommand = "njucli auth login ehall",
  writeNotice = false,
): Promise<FetchResponse> {
  const res = await fetch(url, init);
  if (new URL(res.url).hostname === "authserver.nju.edu.cn" || res.status === 401 || res.status === 403) {
    throw new AppError("AUTH_REQUIRED", `${label}会话未登录或已失效`, { hint: `运行 ${authCommand}`, authCommand });
  }
  if (!res.ok) throw new AppError("REMOTE_UNAVAILABLE", `${label}请求 HTTP ${res.status}${writeNotice ? "；写入结果不明时先查询，勿直接重试" : ""}`);
  return res;
}

export async function ehallJson<T = Row>(
  fetch: FetchLike,
  url: string | URL,
  init: RequestInit | undefined,
  label: string,
  authCommand = "njucli auth login ehall",
  writeNotice = false,
): Promise<T> {
  const res = await ehallFetch(fetch, url, init, label, authCommand, writeNotice);
  try { return JSON.parse(await res.text()) as T; }
  catch { throw new AppError("REMOTE_SCHEMA_CHANGED", `${label}接口未返回 JSON${writeNotice ? "；写入结果不明时先查询，勿直接重试" : ""}`); }
}

export async function readEHallStudentId(fetch: FetchLike, entryUrl: string, label: string): Promise<string> {
  const html = await (await ehallFetch(fetch, entryUrl, undefined, `${label}入口`)).text();
  const match = /var\s+pageMeta\s*=\s*(\{[^\n]+\});/.exec(html);
  if (!match?.[1]) throw new AppError("AUTH_EXPIRED", `${label}应用未返回登录身份，请重新登录 ehall`);
  let meta: unknown;
  try { meta = JSON.parse(match[1]); } catch { throw new AppError("REMOTE_SCHEMA_CHANGED", `${label}入口身份格式变化`); }
  const parsed = z.object({ params: z.object({ USERID: z.string().trim().min(1).optional(), userId: z.string().trim().min(1).optional() }) }).safeParse(meta);
  const studentId = parsed.success ? (parsed.data.params.USERID ?? parsed.data.params.userId) : undefined;
  if (!studentId) throw new AppError("AUTH_EXPIRED", `${label}应用缺少当前登录学号`);
  return studentId;
}

export async function postEHallForm(
  fetch: FetchLike, url: string | URL, referer: string, params: Record<string, string>, label: string, writeNotice = false,
): Promise<Row> {
  const value = await ehallJson<unknown>(fetch, url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest", Referer: referer },
    body: new URLSearchParams(params).toString(),
  }, label, "njucli auth login ehall", writeNotice);
  const parsed = rowSchema.safeParse(value);
  if (!parsed.success) throw new AppError("REMOTE_SCHEMA_CHANGED", `${label}响应格式变化`);
  return parsed.data;
}

export async function emapPage(
  fetch: FetchLike, url: string, referer: string, action: string, params: Record<string, string>,
  page: number, pageSize: number, label: string,
) {
  const result = await postEHallForm(fetch, url, referer, { ...params, pageNumber: String(page), pageSize: String(pageSize) }, label);
  const parsed = z.object({
    code: z.literal("0"),
    datas: z.record(z.string(), z.object({ totalSize: z.number(), rows: z.array(rowSchema) })),
  }).safeParse(result);
  const data = parsed.success ? parsed.data.datas[action] : undefined;
  if (!data) throw new AppError("REMOTE_SCHEMA_CHANGED", `${label}列表查询失败或响应结构变化`);
  return data;
}

export async function emapQuery(
  fetch: FetchLike, root: string, referer: string, action: string, kind: "MINE" | "DATAMODEL", params: Row, label: string,
): Promise<Row[]> {
  const result = await postEHallForm(fetch, `${root}/commoncall/callQuery/${action}-${kind}-QUERY.do`, referer, {
    requestParams: JSON.stringify(params), actionType: kind, actionName: action, dataModelAction: "QUERY",
  }, label);
  const parsed = z.object({ resultCode: z.literal("00000"), data: z.array(rowSchema) }).safeParse(result);
  if (!parsed.success) throw new AppError("REMOTE_SCHEMA_CHANGED", `${label} ${action} 查询失败或响应结构变化`);
  return parsed.data.data;
}

export async function readEHallAttachments(fetch: FetchLike, token: string, label: string): Promise<Array<{ name: string; size: string | number }>> {
  if (!token) return [];
  const res = await fetch(`https://ehallapp.nju.edu.cn/xxfw/sys/emapcomponent/file/getUploadedAttachment/${encodeURIComponent(token)}.do`, { method: "POST" });
  if (!res.ok) throw new AppError("REMOTE_UNAVAILABLE", `未能回读${label}附件列表`);
  const parsed = z.object({ success: z.literal(true), items: z.array(z.object({ name: z.string(), size: z.union([z.string(), z.number()]) })) })
    .safeParse(JSON.parse(await res.text()));
  if (!parsed.success) throw new AppError("REMOTE_SCHEMA_CHANGED", `${label}附件列表格式变化`);
  return parsed.data.items;
}

export async function readEHallAttachmentFiles(paths: string[] | undefined): Promise<Array<{ name: string; bytes: Buffer }>> {
  return Promise.all((paths ?? []).map(async (p) => {
    if (!ALLOWED_ATTACHMENT_EXTS.has(extname(p).toLowerCase())) throw new AppError("INVALID_INPUT", "附件格式不受支持");
    const bytes = await readFile(p);
    if (!bytes.length || bytes.length > 5242880) throw new AppError("INVALID_INPUT", "附件须为非空文件，大小在 5MB 以内");
    return { name: basename(p), bytes };
  }));
}

export async function uploadEHallAttachments(
  fetch: FetchLike,
  files: { name: string; bytes: Uint8Array }[],
  options: { referer?: string; fieldName: "bhFile" | "files[]"; auth?: { appName: string; beanName: string } | undefined },
): Promise<string> {
  const scope = randomUUID().replaceAll("-", ""), token = `${scope}1`, orderMap: Record<string, number> = {};
  for (const file of files) {
    const form = new FormData();
    form.set("scope", scope); form.set("fileToken", token); form.set("storeId", "file"); form.set("isSingle", "0");
    form.set("size", options.fieldName === "bhFile" ? "5120" : "0");
    if (options.fieldName === "bhFile") { form.set("type", extname(file.name).slice(1)); form.set("fileName", ""); }
    form.set(options.fieldName, new Blob([new Uint8Array(file.bytes)], { type: "application/octet-stream" }), file.name);
    const res = await fetch("https://ehallapp.nju.edu.cn/xxfw/sys/emapcomponent/file/uploadTempFile.do", {
      method: "POST", ...(options.referer ? { headers: { referer: options.referer } } : {}), body: form,
    });
    if (!res.ok) throw new AppError("REMOTE_UNAVAILABLE", "附件上传失败；不会自动重试");
    const result = JSON.parse(await res.text()) as Row;
    if (result.success !== true || typeof result.id !== "string") throw new AppError("REMOTE_UNAVAILABLE", String(result.msg ?? "附件上传未确认成功；不会自动重试"));
    orderMap[result.id] = Object.keys(orderMap).length + 1;
  }
  const saved = await fetch(`https://ehallapp.nju.edu.cn/xxfw/sys/emapcomponent/file/saveAttachment/${scope}/${token}.do`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...(options.referer ? { referer: options.referer } : {}) },
    body: new URLSearchParams({
      ...(options.fieldName === "files[]" ? { scope, fileToken: token } : {}),
      attachmentParam: JSON.stringify({ storeId: "file", orderMap }),
      ...(options.auth ? { authAppName: options.auth.appName, authBeanName: options.auth.beanName } : {}),
    }).toString(),
  });
  const savedJson = saved.ok ? (JSON.parse(await saved.text()) as Row) : {};
  if (!saved.ok || savedJson.success !== true) throw new AppError("REMOTE_UNAVAILABLE", String(savedJson.msg ?? "附件保存未确认成功；不会自动重试"));
  return token;
}

export async function switchXxfwRole(
  post: (path: string, params: Record<string, string>) => Promise<Row>, appId: string, appName: string, label: string,
): Promise<void> {
  const config = await post(`../swpubapp/indexmenu/getAppConfig.do?appId=${appId}&appName=${appName}`, {});
  const roles = (config.HEADER as { dropMenu?: { id: string; active?: boolean }[] })?.dropMenu;
  const role = Array.isArray(roles) ? (roles.find((r) => r.active) ?? (roles.length === 1 ? roles[0] : undefined)) : undefined;
  if (!role || !/^\d+$/.test(role.id)) throw new AppError("REMOTE_SCHEMA_CHANGED", `${label}接口结构已变化：当前应用角色`);
  if ((await post(`../funauthapp/api/changeAppRole/${appName}/${role.id}.do`, {})).success !== true) {
    throw new AppError("REMOTE_SCHEMA_CHANGED", `${label}接口结构已变化：应用角色切换`);
  }
  await post("../swpubapp/userinfo/setXgCommonAppRole.do", { requestParamStr: JSON.stringify({ ROLEID: role.id }) });
}
