import type { Command } from "commander";
import { z } from "zod";
import { handle, type CommandRuntime, type FormatOptions } from "../../../src/core/command.js";
import { AppError } from "../../../src/core/errors.js";
import { readJsonInput } from "../../../src/core/guards.js";
import type { McpTool } from "../../../src/mcp/tools.js";
import {
  appId, appPageInput, appPaginationInput, baseInput, columnInput, deleteRowsInput, formInput,
  loadTablePreset, rowsInput, sheetInput, updatesInput, viewInput, type TableServices,
} from "./client.js";

const input = <T>(path: string, schema: z.ZodType<T>) => readJsonInput(path, schema, "表格输入文件");
const json = async (op: Promise<unknown>) => { const data = await op; return { data, text: JSON.stringify(data, null, 2) }; };

export function registerTableCommands(program: Command, s: TableServices, runtime: CommandRuntime): Command {
  const table = program.command("table").description("南大协同表格：模板、登分表、字段与数据填写");
  const on = (cmd: Command, fn: (...a: any[]) => Promise<unknown>) => handle(cmd, runtime, (...a: unknown[]) => json(fn(...a)));

  on(table.command("app-show <app>").description("读取外部应用的页面、字段及表单默认值；app 使用 URL 或 UUID"),
    (app: string) => s.app(appId(app), (c) => c.show()));
  on(table.command("app-rows <app> <page-id>").description("分页读取外部应用表格页的可见记录").option("--page <number>", "页码", "1").option("--size <number>", "每页 1–1000 行", "100"),
    (app: string, pageId: string, o: FormatOptions & { page: string; size: string }) => {
      const id = appId(app), p = appPaginationInput.extend({ pageId: appPageInput }).safeParse({ ...o, pageId });
      if (!p.success) throw new AppError("INVALID_INPUT", "页面 ID 来自 app-show；页码须为正整数，每页 1–1000 行");
      return s.app(id, (c) => c.rows(p.data.pageId, p.data.page, p.data.size));
    });
  on(table.command("form-submit <app> <page-id>").description("通过 API 提交外部应用表单并回读新增记录")
    .requiredOption("--input <path>", "字段名键值对 JSON").requiredOption("--readback-page <id>", "同一工作表的表格页 ID，须显示提交字段"),
    async (app: string, pageId: string, o: FormatOptions & { input: string; readbackPage: string }) => {
      const id = appId(app), p = z.object({ pageId: appPageInput, readbackPage: appPageInput }).safeParse({ pageId, readbackPage: o.readbackPage });
      if (!p.success) throw new AppError("INVALID_INPUT", "表单页与回读页 ID 来自 app-show");
      const data = await input(o.input, formInput);
      return s.app(id, (c) => c.submit(p.data.pageId, data, p.data.readbackPage));
    });
  on(table.command("workspaces").description("列出可访问工作区"), () => s.run((c) => c.workspaces()));
  handle(table.command("bases [query]").description("查找表格及稳定 UUID"), runtime, async (query?: string) => {
    const data = await s.run((c) => c.bases(query));
    return { data, text: data.map((i) => `${i.uuid}\t${i.name}\n${i.url}`).join("\n") };
  });
  handle(table.command("templates [query]").description("查找官方模板及预览链接"), runtime, async (query?: string) => {
    const data = await s.run((c) => c.templates(query));
    return { data, text: data.map((i) => `${i.name}\t${i.display_name}\n${i.link}\n${i.description}`).join("\n\n") };
  });
  on(table.command("preset <name>").description("查看或导出内置模板定义：gradebook（登分表）").option("--output <path>", "保存 JSON 定义供修改"),
    (name: string, o: FormatOptions & { output?: string }) => s.preset(name, o.output));
  on(table.command("show <base>").description("读取工作表、字段、公式和视图；base 使用 UUID"), (base: string) => s.run((c) => c.show(base)));
  on(table.command("rows <base> <sheet>").description("分页读取数据，可按视图筛选和排序")
    .option("--view <name>", "视图名称").option("--page <number>", "页码", "1").option("--size <number>", "每页 1–1000 行", "100"),
    (base: string, sheet: string, o: FormatOptions & { page: string; size: string; view?: string }) => {
      const p = z.object({ page: z.coerce.number().int().min(1), size: z.coerce.number().int().min(1).max(1000) }).safeParse(o);
      if (!p.success) throw new AppError("INVALID_INPUT", "页码须为正整数，每页 1–1000 行");
      return s.run((c) => c.rows(base, sheet, { ...p.data, view: o.view }));
    });
  on(table.command("row <base> <sheet> <row-id>").description("按稳定行 ID 读取一行"), (base: string, sheet: string, rowId: string) => s.run((c) => c.row(base, sheet, rowId)));
  on(table.command("create <name>").description("创建空白表格、复制官方模板或使用自定义结构")
    .option("--template <id>", "官方模板 ID，见 templates").option("--preset <name>", "内置模板：gradebook")
    .option("--input <path>", "自定义表格结构 JSON").option("--workspace <id>", "目标工作区；默认个人工作区"),
    async (name: string, o: FormatOptions & { template?: string; preset?: string; input?: string; workspace?: string }) => {
      if ([o.template, o.preset, o.input].filter(Boolean).length > 1) throw new AppError("INVALID_INPUT", "template、preset、input 选择一种");
      if (o.preset && o.preset !== "gradebook") throw new AppError("INVALID_INPUT", "内置模板：gradebook");
      const workspace = o.workspace === undefined ? undefined : Number(o.workspace);
      if (workspace !== undefined && (!Number.isInteger(workspace) || workspace < 1)) throw new AppError("INVALID_INPUT", "工作区 ID 须为正整数");
      const definition = o.preset ? await loadTablePreset(o.preset) : o.input ? await input(o.input, baseInput) : undefined;
      return s.run((c) => c.create(name, { template: o.template, definition, workspace }));
    });
  on(table.command("sheet-add <base>").description("新增带字段和视图的工作表").requiredOption("--input <path>", "工作表结构 JSON"),
    async (base: string, o: { input: string }) => { const v = await input(o.input, sheetInput); return s.run((c) => c.addSheet(base, v)); });
  on(table.command("column-add <base> <sheet>").description("新增字段，包括公式和选项").requiredOption("--input <path>", "字段定义 JSON"),
    async (base: string, sheet: string, o: { input: string }) => { const v = await input(o.input, columnInput); return s.run((c) => c.addColumn(base, sheet, v)); });
  on(table.command("view-add <base> <sheet>").description("创建筛选、排序、分组视图").requiredOption("--input <path>", "视图定义 JSON"),
    async (base: string, sheet: string, o: { input: string }) => { const v = await input(o.input, viewInput); return s.run((c) => c.addView(base, sheet, v)); });
  on(table.command("view-update <base> <sheet>").description("修改已有视图设置").requiredOption("--input <path>", "视图定义 JSON"),
    async (base: string, sheet: string, o: { input: string }) => { const v = await input(o.input, viewInput); return s.run((c) => c.updateView(base, sheet, v)); });
  on(table.command("append <base> <sheet>").description("新增 1–1000 行并回读结果").requiredOption("--input <path>", "行对象数组 JSON，字段名作键"),
    async (base: string, sheet: string, o: { input: string }) => { const v = await input(o.input, rowsInput); return s.run((c) => c.append(base, sheet, v)); });
  on(table.command("update <base> <sheet>").description("按行 ID 填写字段并回读结果").requiredOption("--input <path>", "[{row_id, row}] JSON"),
    async (base: string, sheet: string, o: { input: string }) => { const v = await input(o.input, updatesInput); return s.run((c) => c.update(base, sheet, v)); });
  const confirmDel = (yes?: boolean, label = "该删除操作") => {
    if (!yes) throw new AppError("INVALID_INPUT", `${label}不可恢复，请核对目标后加上 --yes 确认`);
  };
  on(table.command("row-delete <base> <sheet> <rowIds...>").description("按行 ID 删除 1–1000 行并回读确认（须 --yes）").option("--yes", "确认删除指定行"),
    (base: string, sheet: string, rowIds: string[], o: { yes?: boolean }) => {
      confirmDel(o.yes, "删除行");
      return s.run((c) => c.deleteRows(base, sheet, deleteRowsInput.parse(rowIds)));
    });
  on(table.command("column-delete <base> <sheet> <column>").description("删除指定字段并回读确认（须 --yes）").option("--yes", "确认删除字段"),
    (base: string, sheet: string, column: string, o: { yes?: boolean }) => { confirmDel(o.yes, "删除字段"); return s.run((c) => c.deleteColumn(base, sheet, column)); });
  on(table.command("sheet-delete <base> <sheet>").description("删除指定工作表并回读确认（须 --yes）").option("--yes", "确认删除工作表"),
    (base: string, sheet: string, o: { yes?: boolean }) => { confirmDel(o.yes, "删除工作表"); return s.run((c) => c.deleteSheet(base, sheet)); });
  on(table.command("view-delete <base> <sheet> <view>").description("删除指定视图并回读确认（须 --yes）").option("--yes", "确认删除视图"),
    (base: string, sheet: string, view: string, o: { yes?: boolean }) => { confirmDel(o.yes, "删除视图"); return s.run((c) => c.deleteView(base, sheet, view)); });
  on(table.command("upload <base> <file>").description("上传本地文件或图片到表格资产区，返回可用于写入行的 cellValue").option("--type <type>", "资产类型：file 或 image", "file"),
    (base: string, file: string, o: { type: string }) => {
      if (o.type !== "file" && o.type !== "image") throw new AppError("INVALID_INPUT", "--type 支持 file 或 image");
      return s.run((c) => c.upload(base, file, o.type as "file" | "image"));
    });
  return table;
}

export function registerTableTools(tool: McpTool, s: TableServices): void {
  const target = { base: z.string().min(1), sheet: z.string().min(1) };
  tool("table_workspaces", "列出南大协同表格工作区。", {}, () => s.run((c) => c.workspaces()));
  tool("table_bases", "查找协同表格及 UUID。", { query: z.string().optional() }, ({ query }) => s.run((c) => c.bases(query)));
  tool("table_templates", "查找官方协同表格模板及预览链接。", { query: z.string().optional() }, ({ query }) => s.run((c) => c.templates(query)));
  tool("table_show", "读取协同表格字段、公式和视图。", { base: z.string().min(1) }, ({ base }) => s.run((c) => c.show(base)));
  tool("table_rows", "分页读取工作表，支持视图筛选排序。", {
    base: z.string().min(1), sheet: z.string().min(1), view: z.string().optional(),
    page: z.number().int().min(1).optional(), size: z.number().int().min(1).max(1000).optional(),
  }, ({ base, sheet, ...o }) => s.run((c) => c.rows(base, sheet, o)));
  tool("table_row", "按稳定行 ID 读取记录。", { base: z.string().min(1), sheet: z.string().min(1), rowId: z.string().min(1) },
    ({ base, sheet, rowId }) => s.run((c) => c.row(base, sheet, rowId)));
  tool("table_preset", "读取内置登分表模板；指定 output 时覆盖保存到本地文件。", { name: z.literal("gradebook"), output: z.string().min(1).optional() },
    ({ name, output }) => s.preset(name, output), { destructiveHint: true });
  tool("table_create", "创建空白表格、复制官方模板或使用自定义结构并回读；template、preset 与 definition 选择一种。", {
    name: z.string().trim().min(1), template: z.string().min(1).optional(), definition: baseInput.optional(),
    preset: z.literal("gradebook").optional(), workspace: z.number().int().positive().optional(),
  }, async ({ name, preset, ...o }) => {
    if ([o.template, o.definition, preset].filter(Boolean).length > 1) throw new AppError("INVALID_INPUT", "template、preset 与 definition 选择一种");
    const definition = preset ? await loadTablePreset(preset) : o.definition;
    return s.run((c) => c.create(name, { ...o, definition }));
  }, { destructiveHint: false });
  tool("table_sheet_add", "新增带字段和视图的工作表并回读。", { base: target.base, input: sheetInput }, ({ base, input: v }) => s.run((c) => c.addSheet(base, v)), { destructiveHint: false });
  tool("table_column_add", "新增字段，包括公式和选项，并回读。", { ...target, input: columnInput }, ({ base, sheet, input: v }) => s.run((c) => c.addColumn(base, sheet, v)), { destructiveHint: false });
  tool("table_view_add", "创建筛选、排序和分组视图并回读。", { ...target, input: viewInput }, ({ base, sheet, input: v }) => s.run((c) => c.addView(base, sheet, v)), { destructiveHint: false });
  tool("table_view_update", "更新指定视图的设置并回读。", { ...target, input: viewInput }, ({ base, sheet, input: v }) => s.run((c) => c.updateView(base, sheet, v)), { destructiveHint: true });
  tool("table_append", "新增 1–1000 行并回读，字段名作键。", { ...target, rows: rowsInput }, ({ base, sheet, rows }) => s.run((c) => c.append(base, sheet, rows)), { destructiveHint: false });
  tool("table_update", "按稳定行 ID 更新字段并回读。", { ...target, updates: updatesInput }, ({ base, sheet, updates }) => s.run((c) => c.update(base, sheet, updates)), { destructiveHint: true });
  tool("table_row_delete", "按稳定行 ID 删除 1–1000 行并回读确认；删除不可恢复，须传 confirmed=true。", {
    ...target, rowIds: deleteRowsInput, confirmed: z.boolean().default(false),
  }, ({ base, sheet, rowIds, confirmed }) => {
    if (!confirmed) throw new AppError("INVALID_INPUT", "删除行不可恢复，请确认后传入 confirmed=true");
    return s.run((c) => c.deleteRows(base, sheet, rowIds));
  }, { destructiveHint: true });
  tool("table_column_delete", "删除指定工作表的字段并回读确认；删除不可恢复，须传 confirmed=true。", {
    ...target, column: z.string().min(1), confirmed: z.boolean().default(false),
  }, ({ base, sheet, column, confirmed }) => {
    if (!confirmed) throw new AppError("INVALID_INPUT", "删除字段不可恢复，请确认后传入 confirmed=true");
    return s.run((c) => c.deleteColumn(base, sheet, column));
  }, { destructiveHint: true });
  tool("table_sheet_delete", "删除指定工作表并回读确认；须保留至少一个工作表并传入 confirmed=true。", {
    ...target, confirmed: z.boolean().default(false),
  }, ({ base, sheet, confirmed }) => {
    if (!confirmed) throw new AppError("INVALID_INPUT", "删除工作表不可恢复，请确认后传入 confirmed=true");
    return s.run((c) => c.deleteSheet(base, sheet));
  }, { destructiveHint: true });
  tool("table_view_delete", "删除指定视图并回读确认；删除不可恢复，须传 confirmed=true。", {
    ...target, view: z.string().min(1), confirmed: z.boolean().default(false),
  }, ({ base, sheet, view, confirmed }) => {
    if (!confirmed) throw new AppError("INVALID_INPUT", "删除视图不可恢复，请确认后传入 confirmed=true");
    return s.run((c) => c.deleteView(base, sheet, view));
  }, { destructiveHint: true });
  tool("table_upload", "上传本地文件或图片到协同表格资产区，返回 URL 与可直接写入附件/图片列的 cellValue。", {
    base: z.string().min(1), file: z.string().min(1), type: z.enum(["file", "image"]).default("file"),
  }, ({ base, file, type }) => s.run((c) => c.upload(base, file, type)), { destructiveHint: false });
  tool("table_app_show", "读取外部应用页面、字段和表单默认值。", { app: z.string().min(1) }, ({ app }) => s.app(appId(app), (c) => c.show()));
  tool("table_app_rows", "分页读取外部应用表格页的可见记录。", { app: z.string().min(1), pageId: appPageInput, ...appPaginationInput.shape },
    ({ app, pageId, page, size }) => s.app(appId(app), (c) => c.rows(pageId, page, size)));
  tool("table_form_submit", "提交外部应用表单（支持文本、长文本、日期、数值、布尔、单/多选），并从指定表格页回读新增记录。", {
    app: z.string().min(1), pageId: appPageInput, input: formInput, readbackPage: appPageInput,
  }, ({ app, pageId, input: v, readbackPage }) => s.app(appId(app), (c) => c.submit(pageId, v, readbackPage)), { destructiveHint: false });
}
