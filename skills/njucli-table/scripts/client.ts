import { load } from "cheerio";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { SkillRuntime } from "../../../src/app/runtime.js";
import { withBrowserSession } from "../../../src/auth/browser-session.js";
import type { AuthCredentials } from "../../../src/auth/types.js";
import { parseCampusDate } from "../../../src/core/dates.js";
import { AppError } from "../../../src/core/errors.js";
import { readJsonFile, saveFile } from "../../../src/core/fs.js";
import type { FetchLike } from "../../../src/core/types.js";

const SITE = "https://table.nju.edu.cn";
const pathPart = encodeURIComponent;
const text = z.string().trim().min(1);
const data = z.record(z.string(), z.unknown());
const order = z.strictObject({ column: text, direction: z.enum(["up", "down"]).default("up") });
export const columnInput = z.strictObject({ column_name: text, column_type: text, column_data: data.optional() });
export const viewInput = z.strictObject({
  name: text, sorts: z.array(order).optional(), groupbys: z.array(order).optional(),
  filters: z.array(z.strictObject({ column: text, predicate: text, value: z.unknown().optional() })).optional(),
  conjunction: z.enum(["And", "Or"]).optional(), hidden: z.array(text).optional(),
});
export const sheetInput = z.strictObject({ name: text, columns: z.array(columnInput).min(1), views: z.array(viewInput).optional() })
  .superRefine((sheet, ctx) => {
    if (sheet.columns[0]?.column_type === "formula") ctx.addIssue({ code: "custom", message: "首列使用原始数据字段，公式列放在依赖字段之后" });
    const names = sheet.columns.map((c) => c.column_name), views = (sheet.views ?? []).map((v) => v.name);
    if (new Set(names).size !== names.length || new Set(views).size !== views.length) ctx.addIssue({ code: "custom", message: "同一工作表内字段和视图名称不能重复" });
    for (const v of sheet.views ?? []) {
      for (const n of [...(v.sorts ?? []), ...(v.groupbys ?? []), ...(v.filters ?? [])].map((i) => i.column).concat(v.hidden ?? [])) {
        if (!names.includes(n)) ctx.addIssue({ code: "custom", message: `视图引用了不存在的字段：${n}` });
      }
    }
  });
export const baseInput = z.strictObject({ tables: z.array(sheetInput).min(1) })
  .refine((b) => new Set(b.tables.map((s) => s.name)).size === b.tables.length, "工作表名称不能重复");
const rowInput = z.record(text, z.unknown()).refine((r) => Object.keys(r).length > 0, "行不能为空");
export const formInput = rowInput;
export const appPageInput = z.string().regex(/^[A-Za-z0-9_-]+$/, "页面 ID 来自 app-show");
export const appPaginationInput = z.object({ page: z.coerce.number().int().min(1).default(1), size: z.coerce.number().int().min(1).max(1000).default(100) });
export const rowsInput = z.array(rowInput).min(1).max(1000);
export const deleteRowsInput = z.array(text).min(1).max(1000).refine((ids) => new Set(ids).size === ids.length, "同批次行 ID 不能重复");
export const updatesInput = z.array(z.strictObject({ row_id: text, row: rowInput })).min(1).max(1000)
  .refine((rows) => new Set(rows.map((r) => r.row_id)).size === rows.length, "同批次 row_id 不能重复");

export function appId(target: string): string {
  let id = target.trim();
  if (id.startsWith("https://")) {
    let url: URL;
    try { url = new URL(id); } catch { throw new AppError("INVALID_INPUT", "应用地址需要合法 URL"); }
    const match = url.pathname.match(/^\/external-apps\/([^/]+)\/?$/);
    if (url.origin !== SITE || url.username || url.password || !match) throw new AppError("INVALID_INPUT", "应用地址使用 https://table.nju.edu.cn/external-apps/UUID/");
    id = match[1]!;
  }
  if (!z.uuid().safeParse(id).success) throw new AppError("INVALID_INPUT", "应用标识使用 UUID 或南大表格 external-apps 地址");
  return id;
}

export async function loadTablePreset(name: string) {
  if (name !== "gradebook") throw new AppError("INVALID_INPUT", "内置模板：gradebook");
  return baseInput.parse(JSON.parse(await readFile(new URL("../templates/gradebook.json", import.meta.url), "utf8")));
}

type Cells = Record<string, unknown>;
type TableRow = Cells & { _id: string };
interface TableBase { uuid: string; name: string; workspace_id: number; url: string }
interface Workspace { id: number | string; name: string; type: string; table_list?: TableBase[]; shared_table_list?: TableBase[]; group_shared_dtables?: TableBase[] }
interface TableColumn { key: string; name: string; type: string; data: Cells | null }
interface TableSheet { _id: string; name: string; columns: TableColumn[]; views: Array<Cells & { _id: string; name: string }> }
interface TableTemplate { name: string; display_name: string; description: string; category: string; link: string; card_image_url: string }
interface FormColumn { key: string; is_required: boolean; enable_fill_default_value: boolean; enable_not_change_default_value: boolean; default_value: unknown }
interface AppPage { id: string; name: string; type: string; table_id: string; columns?: FormColumn[]; shown_column_keys?: string[] }

function setting(html: string, name: string): string {
  const m = html.match(new RegExp(String.raw`\b${name}:\s*(['"])(.*?)\1`));
  if (!m) throw new AppError("REMOTE_SCHEMA_CHANGED", `应用页面缺少 ${name}`);
  return m[2]!.replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

export class TableClient {
  private csrf = "";
  private owner = "";
  private readonly tokens = new Map<string, string>();
  constructor(private readonly fetch: FetchLike) {}

  async restoreSession(): Promise<boolean> {
    const res = await this.fetch(`${SITE}/sso/?next=/`);
    if (!res.ok) throw new Error(`协同表格登录返回 HTTP ${res.status}`);
    const url = new URL(res.url);
    if (url.hostname !== "table.nju.edu.cn" || url.pathname.startsWith("/accounts/login")) return false;
    const html = await res.text();
    this.csrf = html.match(/\bcsrfToken:\s*["']([^"']+)["']/)?.[1] ?? "";
    this.owner = html.match(/\busername:\s*["']([^"']+)["']/)?.[1] ?? "";
    if (!this.csrf || !this.owner) throw new AppError("REMOTE_SCHEMA_CHANGED", "协同表格首页缺少会话信息");
    return true;
  }

  workspaces = async () => (await this.web<{ workspace_list: Workspace[] }>("/api/v2.1/workspaces/?detail=true")).workspace_list;

  async bases(query = ""): Promise<TableBase[]> {
    const items = (await this.workspaces()).flatMap((w) =>
      [...(w.table_list ?? []), ...(w.shared_table_list ?? []), ...(w.group_shared_dtables ?? [])]
        .map((b) => ({ uuid: b.uuid, name: b.name, workspace_id: b.workspace_id, url: `${SITE}/workspace/${b.workspace_id}/dtable/${pathPart(b.name)}/` })));
    return [...new Map(items.map((b) => [b.uuid, b])).values()].filter((b) => b.name.toLowerCase().includes(query.toLowerCase()));
  }

  async templates(query = ""): Promise<TableTemplate[]> {
    const { template_list } = await this.web<{ template_list: TableTemplate[] }>("/api/v2.1/templates/");
    return template_list.filter((i) => `${i.display_name} ${i.category} ${i.description}`.toLowerCase().includes(query.toLowerCase()));
  }

  async show(id: string): Promise<{ base: TableBase; tables: TableSheet[] }> {
    return { base: await this.base(id), tables: (await this.gw<{ metadata: { tables: TableSheet[] } }>(id, "metadata/")).metadata.tables };
  }

  async rows(id: string, sheet: string, opts: { page?: number | undefined; size?: number | undefined; view?: string | undefined } = {}) {
    const page = opts.page ?? 1, size = opts.size ?? 100;
    const q = new URLSearchParams({ table_name: sheet, convert_keys: "true", start: String((page - 1) * size), limit: String(size) });
    if (opts.view) q.set("view_name", opts.view);
    const { rows } = await this.gw<{ rows: TableRow[] }>(id, `rows/?${q}`);
    return { page, size, items: rows, nextPage: rows.length === size ? page + 1 : null };
  }

  row = (id: string, sheet: string, rowId: string) =>
    this.gw<TableRow>(id, `rows/${pathPart(rowId)}/?${new URLSearchParams({ table_name: sheet, convert_keys: "true" })}`);

  async create(name: string, opts: { template?: string | undefined; definition?: z.infer<typeof baseInput> | undefined; workspace?: number | undefined } = {}) {
    // Resolve all local choices before the first write; a partial failure leaves the created base available for repair.
    const workspaces = await this.workspaces(), personal = workspaces.find((w) => w.type === "personal"), workspace = opts.workspace ?? Number(personal?.id);
    if (!workspaces.some((i) => Number(i.id) === workspace && i.id !== "")) throw new AppError("INVALID_INPUT", "未找到指定工作区，请先运行 table workspaces");
    if (!opts.template && workspace !== Number(personal?.id)) throw new AppError("INVALID_INPUT", "自定义表格在个人工作区创建；官方模板可指定目标工作区");
    const template = opts.template ? (await this.templates()).find((i) => i.name === opts.template) : undefined;
    if (opts.template && !template) throw new AppError("NOT_FOUND", `未找到模板：${opts.template}`);
    const created = template
      ? (await this.web<{ dtable: TableBase }>("/api/v2.1/dtable-external-link/dtable-copy/", "POST", { link: template.link, dst_workspace_id: String(workspace) })).dtable
      : (await this.web<{ table: TableBase }>("/api/v2.1/dtables/", "POST", { name, owner: this.owner })).table;
    try {
      if (created.name !== name) await this.web(`/api/v2.1/workspace/${workspace}/dtable/`, "PUT", { name: created.name, new_name: name });
      // Locate by UUID after rename: the base name is not a stable identifier.
      let res = await this.show(created.uuid);
      if (res.base.name !== name) throw new Error("表格名称回读不一致");
      if (opts.definition) {
        const defaults = res.tables;
        for (const s of defaults) {
          if (opts.definition.tables.some((i) => i.name === s.name)) {
            const tmp = `njucli-${created.uuid}-${s._id}`;
            await this.gw(created.uuid, "tables/", "PUT", { table_name: s.name, new_table_name: tmp });
            s.name = tmp;
          }
        }
        for (const s of opts.definition.tables) await this.addSheet(created.uuid, s);
        for (const s of defaults) await this.gw(created.uuid, "tables/", "DELETE", { table_name: s.name });
        res = await this.show(created.uuid);
      }
      return res;
    } catch (error) {
      throw new AppError("REMOTE_UNAVAILABLE", `表格已创建，后续设置未完成：${error instanceof Error ? error.message : String(error)}`, {
        details: { baseId: created.uuid, name }, hint: `使用 table show ${created.uuid} 查看并继续设置，勿重复创建`, cause: error,
      });
    }
  }

  async addSheet(id: string, input: z.infer<typeof sheetInput>): Promise<TableSheet> {
    // SeaTable's bulk table creation omits formula dependencies. Insert formulas in definition order.
    const fi = input.columns.findIndex((c) => c.column_type === "formula"), init = fi < 0 ? input.columns.length : Math.max(1, fi);
    const created = await this.gw<TableSheet>(id, "tables/", "POST", { table_name: input.name, lang: "zh-cn", columns: input.columns.slice(0, init) });
    for (const c of input.columns.slice(init)) await this.addColumn(id, input.name, c);
    for (const v of input.views ?? []) await (created.views.some((i) => i.name === v.name) ? this.updateView(id, input.name, v) : this.addView(id, input.name, v));
    const sheet = (await this.show(id)).tables.find((i) => i._id === created._id);
    if (!sheet || input.columns.some((c) => !sheet.columns.some((i) => i.name === c.column_name && i.type === c.column_type))) throw new Error("工作表字段回读不一致");
    return sheet;
  }

  async addColumn(id: string, sheet: string, input: z.infer<typeof columnInput>): Promise<TableColumn> {
    const created = await this.gw<TableColumn>(id, "columns/", "POST", { table_name: sheet, ...input });
    const col = (await this.show(id)).tables.find((i) => i.name === sheet)?.columns.find((i) => i.key === created.key);
    if (!col || col.name !== input.column_name || col.type !== input.column_type) throw new Error("字段回读不一致");
    return col;
  }

  async addView(id: string, sheet: string, input: z.infer<typeof viewInput>) {
    const cfg = await this.viewConfig(id, sheet, input);
    await this.gw(id, `views/?table_name=${pathPart(sheet)}`, "POST", { name: input.name });
    return this.saveView(id, sheet, input.name, cfg);
  }

  async updateView(id: string, sheet: string, input: z.infer<typeof viewInput>) {
    return this.saveView(id, sheet, input.name, await this.viewConfig(id, sheet, input));
  }

  async append(id: string, sheet: string, rows: Cells[]) {
    await this.checkCells(id, sheet, rows);
    const res = await this.gw<{ inserted_row_count: number; row_ids: Array<{ _id: string }> }>(id, "rows/", "POST", { table_name: sheet, rows });
    if (res.inserted_row_count !== rows.length || res.row_ids.length !== rows.length) {
      throw new AppError("REMOTE_UNAVAILABLE", "新增行数与提交不符；请查看表格，不要重复提交", { details: { baseId: id, sheet, rowIds: res.row_ids } });
    }
    return this.readWritten(id, sheet, res.row_ids.map((r, i) => ({ row_id: r._id, row: rows[i]! })));
  }

  async update(id: string, sheet: string, updates: z.infer<typeof updatesInput>) {
    await this.checkCells(id, sheet, updates.map((i) => i.row));
    await this.gw(id, "rows/", "PUT", { table_name: sheet, updates });
    return this.readWritten(id, sheet, updates);
  }

  async deleteRows(id: string, sheetName: string, rowIds: string[]) {
    const ids = deleteRowsInput.parse(rowIds);
    if (!(await this.show(id)).tables.some((i) => i.name === sheetName)) throw new AppError("NOT_FOUND", `未找到工作表：${sheetName}`);
    await this.gw(id, "rows/", "DELETE", { table_name: sheetName, row_ids: ids });
    const target = new Set(ids);
    for (let page = 1; ; page++) {
      const r = await this.rows(id, sheetName, { page, size: 1000 });
      const leftover = r.items.find((i) => target.has(i._id));
      if (leftover) throw new AppError("REMOTE_UNAVAILABLE", `行删除后回读仍存在：${leftover._id}`);
      if (!r.nextPage) break;
    }
    return { deleted: true as const, baseId: id, sheet: sheetName, rowIds: ids };
  }

  async deleteColumn(id: string, sheetName: string, columnName: string) {
    const sheet = (await this.show(id)).tables.find((i) => i.name === sheetName);
    if (!sheet) throw new AppError("NOT_FOUND", `未找到工作表：${sheetName}`);
    const col = sheet.columns.find((c) => c.name === columnName);
    if (!col) throw new AppError("NOT_FOUND", `未找到字段：${columnName}`);
    await this.gw(id, "columns/", "DELETE", { table_name: sheetName, column: col.key });
    if ((await this.show(id)).tables.find((i) => i.name === sheetName)?.columns.some((c) => c.key === col.key)) {
      throw new AppError("REMOTE_UNAVAILABLE", `字段删除后回读仍存在：${columnName}`);
    }
    return { deleted: true as const, baseId: id, sheet: sheetName, column: columnName };
  }

  async deleteSheet(id: string, sheetName: string) {
    const tables = (await this.show(id)).tables;
    if (!tables.some((t) => t.name === sheetName)) throw new AppError("NOT_FOUND", `未找到工作表：${sheetName}`);
    if (tables.length <= 1) throw new AppError("INVALID_INPUT", "工作表为表格内唯一工作表，无法删除");
    await this.gw(id, "tables/", "DELETE", { table_name: sheetName });
    if ((await this.show(id)).tables.some((t) => t.name === sheetName)) throw new AppError("REMOTE_UNAVAILABLE", `工作表删除后回读仍存在：${sheetName}`);
    return { deleted: true as const, baseId: id, sheet: sheetName };
  }

  async deleteView(id: string, sheetName: string, viewName: string) {
    const sheet = (await this.show(id)).tables.find((i) => i.name === sheetName);
    if (!sheet) throw new AppError("NOT_FOUND", `未找到工作表：${sheetName}`);
    if (!sheet.views.some((v) => v.name === viewName)) throw new AppError("NOT_FOUND", `未找到视图：${viewName}`);
    await this.gw(id, `views/${pathPart(viewName)}/?table_name=${pathPart(sheetName)}`, "DELETE");
    if ((await this.show(id)).tables.find((i) => i.name === sheetName)?.views.some((v) => v.name === viewName)) {
      throw new AppError("REMOTE_UNAVAILABLE", `视图删除后回读仍存在：${viewName}`);
    }
    return { deleted: true as const, baseId: id, sheet: sheetName, view: viewName };
  }

  async upload(id: string, filePath: string, type: "file" | "image" = "file") {
    const bytes = await readFile(filePath), name = basename(filePath);
    if (!bytes.length) throw new AppError("INVALID_INPUT", "上传文件不能为空");
    const base = await this.base(id);
    const link = await this.web<{ upload_link: string; parent_path: string; img_relative_path: string; file_relative_path: string }>(
      `/api/v2.1/workspace/${base.workspace_id}/dtable-asset-upload-link/?name=${pathPart(base.name)}`);
    const relPath = type === "image" ? link.img_relative_path : link.file_relative_path;
    const form = new FormData();
    form.set("parent_dir", link.parent_path);
    form.set("relative_path", relPath);
    form.set("file", new Blob([bytes]), name);
    const res = await this.fetch(`${link.upload_link}?ret-json=1`, { method: "POST", headers: { Referer: `${SITE}/` }, body: form });
    const body = await res.text();
    if (!res.ok) throw new AppError("REMOTE_UNAVAILABLE", `协同表格文件上传返回 HTTP ${res.status}`);
    const parsed = z.array(z.object({ name: z.string().min(1), size: z.number(), id: z.string().optional() })).min(1).safeParse(JSON.parse(body));
    if (!parsed.success) throw new AppError("REMOTE_SCHEMA_CHANGED", "协同表格文件上传响应格式变化");
    const uploaded = parsed.data[0]!;
    const url = `${SITE}/workspace/${base.workspace_id}/asset/${id}/${relPath}/${encodeURIComponent(uploaded.name)}`;
    return {
      baseId: id, type, name: uploaded.name, size: uploaded.size, url,
      cellValue: type === "image" ? [url] : [{ name: uploaded.name, size: uploaded.size, type: "file", url }],
    };
  }

  private async readWritten(id: string, sheet: string, updates: z.infer<typeof updatesInput>) {
    const rows: TableRow[] = [];
    for (const u of updates) {
      const row = await this.row(id, sheet, u.row_id);
      const diff = Object.keys(u.row).filter((n) => !isDeepStrictEqual(row[n], u.row[n]) && !(u.row[n] === null && row[n] === ""));
      if (row._id !== u.row_id || diff.length) throw new AppError("REMOTE_UNAVAILABLE", "填写后的回读与提交不一致；请检查指定行，不要重复提交", {
        details: { baseId: id, sheet, rowId: u.row_id, fields: diff },
      });
      rows.push(row);
    }
    return { baseId: id, sheet, rows };
  }

  private async checkCells(id: string, sheetName: string, rows: Cells[]) {
    const sheet = (await this.show(id)).tables.find((i) => i.name === sheetName);
    if (!sheet) throw new AppError("NOT_FOUND", `未找到工作表：${sheetName}`);
    for (const row of rows) for (const [name, value] of Object.entries(row)) {
      const col = sheet.columns.find((i) => i.name === name);
      if (!col) throw new AppError("INVALID_INPUT", `未找到字段：${name}`);
      if (["formula", "link-formula", "auto-number", "creator", "ctime", "last-modifier", "mtime"].includes(col.type)) {
        throw new AppError("INVALID_INPUT", `${name} 由平台自动计算，请填写原始数据字段`);
      }
      if (col.type === "number" && value !== null) {
        if (typeof value !== "number" || !Number.isFinite(value)) throw new AppError("INVALID_INPUT", `${name} 需要数字或 null`);
        const d = col.data;
        if (d?.enable_check_format && ((typeof d.format_min_value === "number" && value < d.format_min_value) || (typeof d.format_max_value === "number" && value > d.format_max_value))) {
          throw new AppError("INVALID_INPUT", `${name} 超出该字段的数值范围`);
        }
      }
    }
  }

  private async viewConfig(id: string, sheetName: string, input: z.infer<typeof viewInput>) {
    const sheet = (await this.show(id)).tables.find((i) => i.name === sheetName);
    if (!sheet) throw new AppError("NOT_FOUND", `未找到工作表：${sheetName}`);
    const key = (n: string) => {
      const c = sheet.columns.find((i) => i.name === n);
      if (!c) throw new AppError("INVALID_INPUT", `视图引用了不存在的字段：${n}`);
      return c.key;
    };
    const cfg: Cells = {};
    if (input.sorts) cfg.sorts = input.sorts.map((i) => ({ column_key: key(i.column), sort_type: i.direction }));
    if (input.groupbys) cfg.groupbys = input.groupbys.map((i) => ({ column_key: key(i.column), sort_type: i.direction }));
    if (input.filters) cfg.filters = input.filters.map((i) => ({ column_key: key(i.column), filter_predicate: i.predicate, filter_term: i.value ?? null }));
    if (input.conjunction) cfg.filter_conjunction = input.conjunction;
    if (input.hidden) cfg.hidden_columns = input.hidden.map(key);
    return cfg;
  }

  private async saveView(id: string, sheet: string, name: string, cfg: Cells) {
    const path = `views/${pathPart(name)}/?table_name=${pathPart(sheet)}`;
    if (Object.keys(cfg).length) await this.gw(id, path, "PUT", cfg);
    const view = await this.gw<Cells>(id, path);
    if (view.name !== name || Object.keys(cfg).some((k) => !isDeepStrictEqual(view[k], cfg[k]))) throw new Error("视图设置回读不一致");
    return view;
  }

  private async base(id: string) {
    const base = (await this.bases()).find((i) => i.uuid === id);
    if (!base) throw new AppError("NOT_FOUND", `未找到可访问表格：${id}，请先运行 table bases`);
    return base;
  }

  private async gw<T>(id: string, path: string, method = "GET", body?: unknown): Promise<T> {
    let token = this.tokens.get(id);
    if (!token) {
      const base = await this.base(id);
      const r = await this.web<{ access_token: string; dtable_uuid: string }>(`/api/v2.1/workspace/${base.workspace_id}/dtable/${pathPart(base.name)}/access-token/`);
      if (r.dtable_uuid !== id) throw new Error("表格访问令牌目标不一致");
      this.tokens.set(id, token = r.access_token);
    }
    return this.json(`${SITE}/api-gateway/api/v2/dtables/${pathPart(id)}/${path}`, {
      method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  private web<T>(path: string, method = "GET", body?: Record<string, string>): Promise<T> {
    return this.json(`${SITE}${path}`, {
      method, headers: { "X-CSRFToken": this.csrf, Referer: `${SITE}/`, "Content-Type": "application/x-www-form-urlencoded" },
      ...(body === undefined ? {} : { body: new URLSearchParams(body).toString() }),
    });
  }

  private async json<T>(url: string, init: RequestInit): Promise<T> {
    const res = await this.fetch(url, init), text = await res.text();
    if (!res.ok) {
      const err = res.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) as { error_message?: string } : undefined;
      throw new AppError("REMOTE_UNAVAILABLE", `协同表格 ${init.method} ${new URL(url).pathname} 返回 HTTP ${res.status}${err?.error_message ? `：${err.error_message}` : ""}`);
    }
    return JSON.parse(text) as T;
  }
}

export class TableAppClient {
  private token = ""; private csrf = ""; private name = "";
  private pages: AppPage[] = []; private tables: TableSheet[] = []; private defaults: Record<string, string> = {};
  readonly url: string;
  constructor(private readonly fetch: FetchLike, private readonly id: string) { this.url = `${SITE}/external-apps/${id}/`; }

  async open(credentials?: AuthCredentials): Promise<void> {
    let res = await this.fetch(this.url);
    if (!res.ok) throw new Error(`应用入口返回 HTTP ${res.status}`);
    if (new URL(res.url).pathname.endsWith("/login/")) {
      if (!credentials) throw new AppError("USER_ACTION_REQUIRED", "请先保存统一认证凭据，再通过 HTTP 登录协同表格应用");
      const loginUrl = `${SITE}/accounts/login/?${new URLSearchParams({ next: new URL(this.url).pathname })}`;
      const login = await this.fetch(loginUrl);
      if (!login.ok) throw new Error(`应用登录入口返回 HTTP ${login.status}`);
      const csrf = load(await login.text())('input[name="csrfmiddlewaretoken"]').val();
      if (typeof csrf !== "string" || !csrf) throw new AppError("REMOTE_SCHEMA_CHANGED", "登录页缺少 CSRF 字段");
      res = await this.fetch(loginUrl, {
        method: "POST", headers: { Referer: loginUrl, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ csrfmiddlewaretoken: csrf, login: credentials.username, password: credentials.password, next: new URL(this.url).pathname }).toString(),
      });
      if (!res.ok) throw new Error(`应用登录返回 HTTP ${res.status}`);
    }
    const finalUrl = new URL(res.url);
    if (finalUrl.origin !== SITE || finalUrl.pathname !== new URL(this.url).pathname) {
      throw new AppError("USER_ACTION_REQUIRED", "应用登录需要处理，请核对统一认证凭据和应用访问权限");
    }
    const html = await res.text();
    if (setting(html, "appUuid") !== this.id) throw new AppError("REMOTE_SCHEMA_CHANGED", "应用入口标识不一致");
    this.token = setting(html, "accessToken"); this.csrf = setting(html, "csrfToken");
    const cfg = JSON.parse(setting(html, "appConfig")) as { app_name: string; settings: { pages: AppPage[] } };
    this.name = cfg.app_name; this.pages = cfg.settings.pages;
    this.defaults = { "{creator.id}": setting(html, "userIdInOrg"), "{creator.name}": setting(html, "name") };
    this.tables = (await this.api<{ tables: TableSheet[] }>("metadata/")).tables;
  }

  show() {
    return { appId: this.id, name: this.name, url: this.url, pages: this.pages.map((p) => ({
      id: p.id, name: p.name, type: p.type, tableId: p.table_id,
      columns: this.table(p).columns.filter((c) => p.type === "form" ? p.columns?.some((f) => f.key === c.key) : p.shown_column_keys?.includes(c.key))
        .map((c) => ({ ...c, form: p.columns?.find((f) => f.key === c.key) })),
    })) };
  }

  async rows(pageId: string, page = 1, size = 100) {
    this.page(pageId, "table");
    const r = await this.api<{ success: boolean; error_message: string; metadata: TableColumn[]; results: TableRow[] }>(
      `rows/?${new URLSearchParams({ page_id: pageId, start: String((page - 1) * size), limit: String(size) })}`);
    if (!r.success) throw new AppError("REMOTE_UNAVAILABLE", r.error_message || "应用记录读取失败");
    const items = r.results.map((row) => {
      const item: TableRow = { _id: row._id };
      for (const c of r.metadata) if (Object.hasOwn(row, c.key)) item[c.name] = row[c.key];
      return item;
    });
    return { appId: this.id, pageId, page, size, items, nextPage: items.length === size ? page + 1 : null };
  }

  async submit(pageId: string, input: Cells, readbackPageId: string) {
    const page = this.page(pageId, "form"), readback = this.page(readbackPageId, "table");
    if (page.table_id !== readback.table_id) throw new AppError("INVALID_INPUT", "回读页须与表单关联同一工作表");
    const cols = this.table(page).columns, row: Cells = { ...input };
    for (const name of Object.keys(row)) if (!page.columns?.some((f) => cols.find((c) => c.key === f.key)?.name === name)) throw new AppError("INVALID_INPUT", `表单缺少字段：${name}`);
    for (const f of page.columns ?? []) {
      const col = cols.find((c) => c.key === f.key);
      if (!col) throw new AppError("REMOTE_SCHEMA_CHANGED", `表单字段缺少列定义：${f.key}`);
      if (f.enable_fill_default_value && (!Object.hasOwn(row, col.name) || f.enable_not_change_default_value)) {
        const val = typeof f.default_value === "string" ? this.defaults[f.default_value] ?? f.default_value : f.default_value;
        if (typeof val === "string" && /\{creator\./.test(val)) throw new AppError("INVALID_INPUT", `请显式提供字段：${col.name}`);
        if (f.enable_not_change_default_value && Object.hasOwn(row, col.name) && !isDeepStrictEqual(row[col.name], val)) throw new AppError("INVALID_INPUT", `${col.name} 使用当前账号的固定默认值`);
        row[col.name] = val;
      }
      const val = row[col.name];
      if (val === null || val === undefined || val === "") { if (f.is_required) throw new AppError("INVALID_INPUT", `请填写必填字段：${col.name}`); continue; }
      if (["text", "long-text", "email", "url"].includes(col.type) && typeof val === "string") {
        row[col.name] = col.type === "long-text" ? val : val.trim();
        if (f.is_required && !String(row[col.name]).trim()) throw new AppError("INVALID_INPUT", `请填写必填字段：${col.name}`);
      } else if (col.type === "date" && typeof val === "string") {
        row[col.name] = col.data?.format === "YYYY-MM-DD" ? parseCampusDate(val) : val.trim();
      } else if (col.type === "number" && typeof val === "number" && Number.isFinite(val)) {
        row[col.name] = val;
      } else if (col.type === "checkbox" && typeof val === "boolean") {
        row[col.name] = val;
      } else if (col.type === "single-select" && typeof val === "string") {
        const opts = Array.isArray(col.data?.options) ? (col.data.options as Array<{ name?: string }>).map((o) => o.name).filter(Boolean) : [];
        if (opts.length && !opts.includes(val)) throw new AppError("INVALID_INPUT", `${col.name} 可选值：${opts.join("、")}`);
        row[col.name] = val;
      } else if (col.type === "multiple-select" && Array.isArray(val) && val.every((x) => typeof x === "string")) {
        const opts = Array.isArray(col.data?.options) ? (col.data.options as Array<{ name?: string }>).map((o) => o.name).filter(Boolean) : [];
        const invalid = val.find((x) => opts.length && !opts.includes(x));
        if (invalid) throw new AppError("INVALID_INPUT", `${col.name} 包含无效选项：${invalid}`);
        row[col.name] = val;
      } else {
        throw new AppError("INVALID_INPUT", `当前表单提交字段值与列类型 ${col.type} 不匹配：${col.name}`);
      }
    }
    for (const name of Object.keys(row)) if (!cols.some((c) => c.name === name && readback.shown_column_keys?.includes(c.key))) throw new AppError("INVALID_INPUT", `回读页须包含提交字段：${name}`);
    const before = new Set((await this.allRows(readbackPageId)).map((r) => r._id));
    const res = await this.api<{ success: boolean }>("form-submit/", { app_page_id: pageId, row_data: row, new_linked_rows: [], link_rows: [] });
    if (res.success !== true) throw new AppError("REMOTE_UNAVAILABLE", "表单提交结果待确认，请先读取记录", { details: { appId: this.id, pageId, readbackPageId } });
    try {
      const matches = (await this.allRows(readbackPageId)).filter((item) => !before.has(item._id) && Object.entries(row).every(([name, val]) => {
        const actual = item[name];
        if (val === null) return actual === null || actual === undefined || actual === "";
        if (cols.find((c) => c.name === name)?.type === "date") return typeof actual === "string" && (actual === val || actual.startsWith(`${val}T`));
        return isDeepStrictEqual(actual, val);
      }));
      if (matches.length !== 1) throw new Error("新增记录与提交字段的匹配数须为 1");
      return { appId: this.id, pageId, readbackPageId, url: `${this.url}?page_id=${encodeURIComponent(readbackPageId)}`, row: matches[0]! };
    } catch (cause) {
      throw new AppError("REMOTE_UNAVAILABLE", "提交已受理，回读待确认，请先读取记录", { details: { appId: this.id, pageId, readbackPageId, submitted: true }, cause });
    }
  }

  private async allRows(pageId: string): Promise<TableRow[]> {
    const rows: TableRow[] = [];
    for (let p: number | null = 1; p !== null;) { const r = await this.rows(pageId, p, 1000); rows.push(...r.items); p = r.nextPage; }
    return rows;
  }
  private page(id: string, type: string) {
    const p = this.pages.find((i) => i.id === id && i.type === type);
    if (!p) throw new AppError("INVALID_INPUT", `应用缺少 ${type} 页面：${id}`);
    return p;
  }
  private table(p: AppPage) {
    const t = this.tables.find((i) => i._id === p.table_id);
    if (!t) throw new AppError("REMOTE_SCHEMA_CHANGED", `应用页面关联的工作表缺失：${p.id}`);
    return t;
  }
  private async api<T>(path: string, body?: unknown): Promise<T> {
    const res = await this.fetch(`${SITE}/api/v2.1/universal-apps/${this.id}/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Token ${this.token}`, "X-CSRFToken": this.csrf, Referer: this.url, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) throw new AppError("REMOTE_UNAVAILABLE", `应用 ${path.split("?")[0]} 返回 HTTP ${res.status}`);
    return JSON.parse(await res.text()) as T;
  }
}

export interface TableServices {
  run: <T>(op: (client: TableClient) => Promise<T>) => Promise<T>;
  app: <T>(id: string, op: (client: TableAppClient) => Promise<T> | T) => Promise<T>;
  preset: (name: string, output?: string) => Promise<unknown>;
}

export function createTableServices({ withBrowser, accountStore, auth }: SkillRuntime): TableServices {
  return {
    run: <T>(op: (c: TableClient) => Promise<T>) => {
      let c: TableClient;
      return withBrowser("table", () => op(c), async (s) => (c = new TableClient(s.request)).restoreSession());
    },
    app: async <T>(id: string, op: (c: TableAppClient) => Promise<T> | T) => {
      const account = await accountStore.current();
      return withBrowserSession(account, true, async (s) => {
        const c = new TableAppClient(s.request, id);
        await auth.ensureSession(account, "table", async () => { await c.open(await readJsonFile<AuthCredentials>(join(account.configDir, "auth.json"))); return true; });
        return op(c);
      });
    },
    preset: async (name: string, output?: string) => {
      const data = await loadTablePreset(name);
      return output ? saveFile(output, JSON.stringify(data, null, 2) + "\n") : data;
    },
  };
}
