import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { z } from "zod";
import { AppError } from "../../../src/core/errors.js";
import type { FetchLike } from "../../../src/core/types.js";
import { ehallFetch, switchXxfwRole, uploadEHallAttachments, type Row } from "./emap.js";

const BASE = "https://ehallapp.nju.edu.cn/xxfw/sys/yjsjbxxappnju/", APP_ID = "5897665714264135";
export const PROFILE_KINDS = ["papers", "awards", "patents", "books", "projects"] as const;
export type ProfileKind = typeof PROFILE_KINDS[number];
export const profileInputSchema = z.record(z.string(), z.union([z.string(), z.number().finite(), z.boolean()]));
type Input = z.infer<typeof profileInputSchema>;
type Choice = { id: string; name: string };
type Control = { name: string; caption?: string; dataType?: string; xtype?: string; required?: boolean; hidden?: boolean; readonly?: boolean; dataSize?: number | number[]; url?: string; "form.hidden"?: boolean; "form.readonly"?: boolean };
type Model = { name: string; controls: Control[] };
const DEFINITIONS: Record<ProfileKind, { type: number; section: string; model: string; page: string; fields: Record<string, string> }> = {
  papers: { type: 10, section: "JBXXLWQK", model: "xslwqkbd", page: "baseInfo", fields: {
    title: "LWTM", affiliation: "DYSMDW", journal: "FBQK", journalLevel: "KWJB", published: "YL2",
    publishedOn: "FBRQ", acceptedOn: "YL3", wordCount: "ZS", authorRole: "ZZWC", impactFactor: "YXYZ", remarks: "BZ",
  } },
  awards: { type: 7, section: "JBXXXWJL", model: "xsjlxxbd", page: "baseInfo", fields: {
    title: "JLMC", awardedOn: "HJRQ", organization: "JLBM", amount: "JLJE", level: "JLJB", ranking: "HJPMQK", description: "JLSM", remarks: "BZ",
  } },
  patents: { type: 11, section: "JBXXZLQK", model: "xszlqkbd", page: "baseInfo", fields: {
    title: "ZLMC", number: "ZLBH", inventorRank: "BRPM", type: "ZLLX", category: "ZLLB", status: "WCQK", date: "HDSJ",
    projectLevel: "XMJB", projectCategory: "XMLB", projectNumber: "XMH", projectTitle: "XMMC", projectLeaderId: "XMFZRXGH",
    projectLeader: "XMFZRXM", funding: "XMJF", fundingSource: "JFLY", studentRank: "XSPM",
  } },
  books: { type: 13, section: "JBXXZZQK", model: "xszzqkbd", page: "wdxx", fields: {
    title: "ZZM", category: "ZZLB", ranking: "ZZPM", publisher: "CBDW", publishedOn: "CBSJ",
  } },
  projects: { type: 14, section: "JBXXDSKYXM", model: "dskyxmqkbd", page: "wdxx", fields: {
    title: "XMMC", participatedOn: "CYSJ", hasPublication: "FBJG",
  } },
};
type Context = { userId: string; editable: boolean; requiresReview: boolean; sections: Row[] };

/** 研究生个人扩展资料，沿用官方的栏目配置、表单模型与整组保存流程。 */
export class EHallProfileClient {
  private referer = new URL("*default/index.do", BASE).href;
  private models = new Map<string, Model[]>();
  constructor(private readonly fetch: FetchLike) {}

  async profile(kind?: ProfileKind) {
    const ctx = await this.prepare(), categories = [];
    for (const k of kind ? [kind] : PROFILE_KINDS) {
      const sec = ctx.sections.find((s) => s.NRDZ === DEFINITIONS[k].section);
      if (!sec) { if (kind) throw new AppError("NOT_FOUND", "当前账号未开放此资料栏目"); continue; }
      categories.push({ ...this.cat(k, ctx, sec), fields: this.fields(k, await this.controls(k)),
        records: (await this.rows(k, ctx.userId)).map((r) => this.record(k, r)) });
    }
    return { url: `${this.referer}#/wdxx`, categories };
  }

  async profileFields(kind: ProfileKind) {
    const ctx = await this.prepare(), sec = this.section(kind, ctx), controls = await this.controls(kind), fields = this.fields(kind, controls);
    for (const f of fields) {
      const c = controls.find((i) => i.name === DEFINITIONS[kind].fields[f.name])!;
      if (c.url) f.choices = await this.choices(c);
    }
    return { ...this.cat(kind, ctx, sec), fields, attachments: controls.some((c) => c.name === "FJ" && visible(c)) };
  }

  async addProfile(kind: ProfileKind, input: Input, attachments: string[] = [], dryRun = false) {
    const ctx = await this.prepare(), sec = this.section(kind, ctx);
    if (!this.cat(kind, ctx, sec).editable) throw new AppError("USER_ACTION_REQUIRED", "当前维护批次或资料栏目不允许编辑", { hint: "请在官方页面确认开放时间与审核状态" });
    const controls = await this.controls(kind), row = await this.inputRow(kind, input, controls), fj = controls.find((c) => c.name === "FJ" && visible(c));
    if (attachments.length && !fj) throw new AppError("INVALID_INPUT", "此栏目当前未开放附件上传");
    if (fj?.required && !attachments.length) throw new AppError("INVALID_INPUT", "请提供佐证材料附件");
    const files = await Promise.all(attachments.map(async (p) => ({ name: basename(p), bytes: await readFile(p) })));
    const prev = await this.rows(kind, ctx.userId);
    const payload: Row = { ...row, XSBH: ctx.userId, TYPE: DEFINITIONS[kind].type, NRDM: str(sec, "NRDM"), ...(kind === "papers" ? { YL1: "0" } : {}) };
    const plan = { kind, name: str(sec, "NRMC"), values: input, attachments: files.map((f) => ({ name: f.name, size: f.bytes.length })), previousCount: prev.length, requiresReview: ctx.requiresReview };
    if (dryRun) return { submitted: false as const, plan };
    if (files.length) {
      payload.FJ = await uploadEHallAttachments(this.fetch, files, { referer: this.referer, fieldName: "files[]", auth: { appName: "yjsjbxxappnju", beanName: "jbxxFileOpAuthManager" } });
      const cur = await this.rows(kind, ctx.userId);
      if (cur.length !== prev.length || prev.some((o) => !cur.some((r) => r.WID === o.WID && matches(r, o)))) {
        throw new AppError("USER_ACTION_REQUIRED", "附件上传期间资料已变化，本次未保存资料", { hint: `运行 njucli ehall profile ${kind} 核对当前记录后再操作` });
      }
    }
    // 官网保存整个栏目；每条原记录原样保留，再追加本次资料。
    await this.custom("modules/infoStudent/saveStuExtendInfo.do", [...prev.map((r) => ({ ...r, TYPE: payload.TYPE, NRDM: payload.NRDM })), payload], "data");
    const saved = await this.rows(kind, ctx.userId), prevIds = new Set(prev.map((r) => str(r, "WID")));
    const added = saved.filter((r) => !prevIds.has(str(r, "WID")) && matches(r, payload));
    if (added.length !== 1 || prev.some((o) => !saved.some((r) => r.WID === o.WID && matches(r, o)))) {
      throw new AppError("REMOTE_SCHEMA_CHANGED", "保存后未能核对新增资料及原有记录", { hint: `先运行 njucli ehall profile ${kind} 核对，勿直接重复提交` });
    }
    if (files.length) await this.verifyAttachments(String(payload.FJ), files);
    return { submitted: true as const, plan, record: this.record(kind, added[0]!) };
  }

  async updateProfile(kind: ProfileKind, id: string, input: Input, attachments: string[] = [], dryRun = false) {
    const ctx = await this.prepare(), sec = this.section(kind, ctx);
    if (!this.cat(kind, ctx, sec).editable) throw new AppError("USER_ACTION_REQUIRED", "当前维护批次或资料栏目不允许编辑", { hint: "请在官方页面确认开放时间与审核状态" });
    const prev = await this.rows(kind, ctx.userId), existing = prev.find((r) => r.WID === id);
    if (!existing) throw new AppError("NOT_FOUND", "本人资料中没有此记录");
    if (existing.KZXXWID || (kind === "papers" && String(existing.YL1) !== "0")) throw new AppError("USER_ACTION_REQUIRED", "此记录由学校系统维护，请联系对应管理部门");
    if (!Object.keys(input).length && !attachments.length) throw new AppError("INVALID_INPUT", "请至少修改一个字段或提供附件");
    const controls = await this.controls(kind), mergedLogical: Input = {};
    for (const [name, remote] of Object.entries(DEFINITIONS[kind].fields)) {
      const val = existing[remote];
      if (val === null || val === undefined || val === "") continue;
      if (["published", "hasPublication"].includes(name)) mergedLogical[name] = String(val) === "1";
      else {
        const c = controls.find((i) => i.name === remote);
        if (!c || !visible(c)) continue;
        if (c.dataType === "int" || c.dataType === "double") mergedLogical[name] = Number(val);
        else mergedLogical[name] = String(val);
      }
    }
    for (const [k, v] of Object.entries(input)) mergedLogical[k] = v;
    if (kind === "papers") {
      if (input.published === true) delete mergedLogical.acceptedOn;
      if (input.published === false) delete mergedLogical.publishedOn;
    }
    const row = await this.inputRow(kind, mergedLogical, controls), fj = controls.find((c) => c.name === "FJ" && visible(c));
    if (attachments.length && !fj) throw new AppError("INVALID_INPUT", "此栏目当前未开放附件上传");
    const files = await Promise.all(attachments.map(async (p) => ({ name: basename(p), bytes: await readFile(p) })));
    const payload: Row = { ...existing, ...row, XSBH: ctx.userId, TYPE: DEFINITIONS[kind].type, NRDM: str(sec, "NRDM") };
    const plan = { kind, id, name: str(sec, "NRMC"), values: input, attachments: files.map((f) => ({ name: f.name, size: f.bytes.length })), requiresReview: ctx.requiresReview };
    if (dryRun) return { updated: false as const, plan };
    if (files.length) {
      payload.FJ = await uploadEHallAttachments(this.fetch, files, { referer: this.referer, fieldName: "files[]", auth: { appName: "yjsjbxxappnju", beanName: "jbxxFileOpAuthManager" } });
      const cur = await this.rows(kind, ctx.userId);
      if (cur.length !== prev.length || prev.some((o) => !cur.some((r) => r.WID === o.WID && matches(r, o)))) {
        throw new AppError("USER_ACTION_REQUIRED", "附件上传期间资料已变化，本次未保存资料", { hint: `运行 njucli ehall profile ${kind} 核对当前记录后再操作` });
      }
    }
    const nextRows = prev.map((r) => ({ ...(r.WID === id ? payload : r), TYPE: payload.TYPE, NRDM: payload.NRDM }));
    await this.custom("modules/infoStudent/saveStuExtendInfo.do", nextRows, "data");
    const saved = await this.rows(kind, ctx.userId), target = saved.find((r) => r.WID === id);
    if (!target || !matches(target, row) || (files.length && String(target.FJ ?? "") !== String(payload.FJ))
      || prev.some((o) => o.WID !== id && !saved.some((r) => r.WID === o.WID && matches(r, o)))) {
      throw new AppError("REMOTE_SCHEMA_CHANGED", "保存后未能核对更新结果及原有记录", { hint: `先运行 njucli ehall profile ${kind} 核对，勿直接重复提交` });
    }
    if (files.length) await this.verifyAttachments(String(payload.FJ), files);
    return { updated: true as const, plan, record: this.record(kind, target) };
  }

  async removeProfile(kind: ProfileKind, id: string) {
    const ctx = await this.prepare(), sec = this.section(kind, ctx);
    if (!this.cat(kind, ctx, sec).editable) throw new AppError("USER_ACTION_REQUIRED", "当前维护批次或资料栏目不允许编辑", { hint: "请在官方页面确认开放时间与审核状态" });
    const prev = await this.rows(kind, ctx.userId), row = prev.find((r) => r.WID === id);
    if (!row) throw new AppError("NOT_FOUND", "本人资料中没有此记录");
    if (row.KZXXWID || (kind === "papers" && String(row.YL1) !== "0")) throw new AppError("USER_ACTION_REQUIRED", "此记录由学校系统维护，请联系对应管理部门");
    await this.custom("modules/infoStudent/deleteStuExtendInfo.do", { ...row, TYPE: DEFINITIONS[kind].type, NRDM: str(sec, "NRDM") });
    const saved = await this.rows(kind, ctx.userId);
    if (saved.some((r) => r.WID === id) || prev.some((o) => o.WID !== id && !saved.some((r) => r.WID === o.WID && matches(r, o)))) {
      throw new AppError("REMOTE_SCHEMA_CHANGED", "删除后回读核对失败", { hint: `运行 njucli ehall profile ${kind} 查看当前资料` });
    }
    return { removed: true as const, kind, id, title: this.record(kind, row).title };
  }

  private async prepare(): Promise<Context> {
    this.models.clear();
    const res = await ehallFetch(this.fetch, `https://ehall.nju.edu.cn/appShow?appId=${APP_ID}`, undefined, "个人资料");
    const html = await res.text(), url = new URL(res.url);
    if (url.origin !== new URL(BASE).origin || !url.pathname.startsWith(new URL(BASE).pathname)) throw new AppError("AUTH_REQUIRED", "未能进入研究生个人信息应用");
    this.referer = res.url;
    const meta = html.match(/var pageMeta\s*=\s*(\{[^\n]*\});/);
    if (!meta) throw schema("pageMeta");
    const userId = str((JSON.parse(meta[1]!) as { params: Row }).params, "USERID");
    await switchXxfwRole((p, params) => this.post(p, params), APP_ID, "yjsjbxxappnju", "个人资料");
    const batch = (await this.custom("modules/infoStudent/getStuBatchInfo.do", { XSBH: userId })).data as Row;
    if (!batch || batch.XSBH !== userId) throw schema("本人维护批次");
    const open = batch.SFXS === "0" || (typeof batch.XTDQSJ === "string" && typeof batch.WHKSRQ === "string" && typeof batch.WHJSRQ === "string" && batch.XTDQSJ >= batch.WHKSRQ && batch.XTDQSJ <= batch.WHJSRQ);
    const flow = open ? (await this.custom("modules/infoStudent/getLcslInfo.do", { SLDM: str(batch, "SHLC") }, "data")).data : [];
    if (!Array.isArray(flow)) throw schema("维护审核流程");
    const requiresReview = open && flow.length > 1;
    const editable = !!batch.PCDM && (open ? !requiresReview || batch.SHZT === undefined || String(batch.SHZT) === "0" || batch.SFTH === "1" || batch.SHZT === "99" : batch.SFYXRCWH === "1");
    const groups = (await this.custom("../swpubapp/baseInfoSet/getSetFzInfo.do", { APP: "yjsjbxxappnju", querySetting: JSON.stringify([[{ name: "NRLXDM", caption: "", builder: "equal", linkOpt: "AND", value: "LXDM5" }, { name: "NRLXDM", caption: "", builder: "equal", linkOpt: "OR", value: "LXDM3" }]]) })).data;
    if (!Array.isArray(groups)) throw schema("资料分组");
    const sections: Row[] = [];
    for (const g of groups as Row[]) {
      const list = (await this.custom("../swpubapp/baseInfoSet/getSetNrInfo.do", { APP: "yjsjbxxappnju", ID: str(g, "id") })).data;
      if (!Array.isArray(list)) throw schema("资料栏目");
      sections.push(...list as Row[]);
    }
    return { userId, editable, requiresReview, sections };
  }

  private section(kind: ProfileKind, ctx: Context) {
    const r = ctx.sections.find((s) => s.NRDZ === DEFINITIONS[kind].section);
    if (!r) throw new AppError("NOT_FOUND", "当前账号未开放此资料栏目");
    return r;
  }
  private cat = (kind: ProfileKind, ctx: Context, sec: Row) => ({
    kind, name: str(sec, "NRMC"), editable: ctx.editable && sec.CZLX === "1" && sec.XSKWH === "1", requiresReview: ctx.requiresReview,
  });

  private async controls(kind: ProfileKind): Promise<Control[]> {
    const def = DEFINITIONS[kind];
    let models = this.models.get(def.page);
    if (!models) {
      const r = await this.post(`modules/${def.page}.do`, { "*json": "1" });
      if (!Array.isArray(r.models)) throw schema("表单模型");
      this.models.set(def.page, models = r.models as Model[]);
    }
    const controls = models.find((m) => m.name === def.model)?.controls;
    if (!Array.isArray(controls)) throw schema(def.model);
    return controls;
  }

  private fields(kind: ProfileKind, controls: Control[]) {
    return Object.entries(DEFINITIONS[kind].fields).flatMap(([name, remote]) => {
      const c = controls.find((i) => i.name === remote);
      if (!c || !visible(c)) return [];
      return [{ name, label: c.caption ?? remote, required: c.required === true,
        ...(kind === "papers" && ["FBRQ", "YL3"].includes(remote) ? { requiredWhen: { published: remote === "FBRQ" } } : {}),
        type: ["published", "hasPublication"].includes(name) ? "boolean" : c.xtype === "date-local" ? "date" : c.url ? "choice" : c.dataType === "int" ? "integer" : c.dataType === "double" ? "number" : "string",
        maxLength: typeof c.dataSize === "number" && c.dataType === "String" ? c.dataSize : null }] as Array<{
          name: string; label: string; required: boolean; requiredWhen?: { published: boolean }; type: string; maxLength: number | null; choices?: Choice[];
        }>;
    });
  }

  private async inputRow(kind: ProfileKind, input: Input, controls: Control[]): Promise<Row> {
    const fields = this.fields(kind, controls), row: Row = {};
    for (const [name, value] of Object.entries(input)) {
      const f = fields.find((i) => i.name === name);
      if (!f) throw new AppError("INVALID_INPUT", `当前表单不支持字段：${name}`);
      const c = controls.find((i) => i.name === DEFINITIONS[kind].fields[name])!;
      let res: string;
      if (f.type === "boolean") { if (typeof value !== "boolean") throw new AppError("INVALID_INPUT", `${name} 应为 true 或 false`); res = value ? "1" : "0"; }
      else if (f.type === "number" || f.type === "integer") {
        if (typeof value !== "number" || value < 0 || (f.type === "integer" && !Number.isSafeInteger(value))) throw new AppError("INVALID_INPUT", `${name} 应为非负${f.type === "integer" ? "整数" : "数值"}`);
        res = String(value);
        if (Array.isArray(c.dataSize)) {
          const [digits, prec] = c.dataSize, [w, frac = ""] = res.split(".");
          if (res.includes("e") || w!.length + frac.length > digits! || frac.length > prec!) throw new AppError("INVALID_INPUT", `${name} 超出官网允许的金额精度`);
        } else if (typeof c.dataSize === "number" && res.length > c.dataSize) throw new AppError("INVALID_INPUT", `${name} 超出官网允许的长度`);
      } else {
        if (typeof value !== "string" || !value.trim()) throw new AppError("INVALID_INPUT", `${name} 应为非空文本`);
        res = value.trim();
        if (f.maxLength !== null && res.length > f.maxLength) throw new AppError("INVALID_INPUT", `${name} 最多 ${f.maxLength} 个字符`);
        if (f.type === "date" && !z.iso.date().safeParse(res).success) throw new AppError("INVALID_INPUT", `${name} 应为有效日期 YYYY-MM-DD`);
        if (f.type === "choice") {
          const m = (await this.choices(c)).filter((i) => i.id === res || i.name.trim() === res);
          if (m.length !== 1) throw new AppError("INVALID_INPUT", `${f.label}无法唯一匹配：${res}`, { hint: `运行 njucli ehall profile-fields ${kind} 获取官网选项` });
          res = m[0]!.id;
        }
      }
      row[c.name] = res;
    }
    if (kind === "papers") {
      if (input.published === true && input.acceptedOn !== undefined) throw new AppError("INVALID_INPUT", "已发表论文填写 publishedOn；录用日期用于尚未发表的论文");
      if (input.published === false && input.publishedOn !== undefined) throw new AppError("INVALID_INPUT", "尚未发表的论文填写 acceptedOn");
    }
    for (const c of controls.filter((i) => visible(i) && i.required && i.name !== "FJ" && i.name !== "YL1")) {
      if (kind === "papers" && ((c.name === "FBRQ" && input.published === false) || (c.name === "YL3" && input.published === true))) continue;
      if (row[c.name] === undefined) throw new AppError("INVALID_INPUT", `请填写：${c.caption ?? c.name}`, { hint: `运行 njucli ehall profile-fields ${kind} 查看填写字段` });
    }
    return row;
  }

  private record(kind: ProfileKind, row: Row) {
    const values: Input = {};
    for (const [n, remote] of Object.entries(DEFINITIONS[kind].fields)) {
      if (row[remote] == null || row[remote] === "") continue;
      values[n] = ["published", "hasPublication"].includes(n) ? String(row[remote]) === "1" : String(row[`${remote}_DISPLAY`] ?? row[remote]);
    }
    return { id: str(row, "WID"), title: str(row, DEFINITIONS[kind].fields.title!), values, attachmentToken: row.FJ ? String(row.FJ) : null };
  }

  private async rows(kind: ProfileKind, userId: string): Promise<Row[]> {
    const data = (await this.custom("modules/infoStudent/getStuExtendInfo.do", { TYPE: DEFINITIONS[kind].type, XSBH: userId })).data;
    if (!Array.isArray(data) || data.some((r: Row) => r.XSBH !== userId)) throw schema("本人扩展资料");
    for (const r of data as Row[]) str(r, "WID");
    return data as Row[];
  }

  private async choices(c: Control): Promise<Choice[]> {
    const url = new URL(c.url!, BASE);
    if (url.origin !== new URL(BASE).origin || !url.pathname.startsWith("/xxfw/code/")) throw schema("字段字典地址");
    const rows = ((await this.post(url.href, {})).datas as { code?: { rows?: Choice[] } })?.code?.rows;
    if (!Array.isArray(rows) || rows.some((r) => typeof r.id !== "string" || typeof r.name !== "string")) throw schema("字段字典");
    return rows.map((r) => ({ id: r.id, name: r.name.trim() }));
  }

  private async verifyAttachments(token: string, files: { name: string; bytes: Buffer }[]) {
    const r = await this.post(`../emapcomponent/file/getUploadedAttachment/${token}.do`, {}), items = r.items as { name: string; size: string | number }[];
    if (r.success !== true || !Array.isArray(items) || items.length !== files.length || files.some((f) => !items.some((i) => i.name === f.name && Number(i.size) === f.bytes.length))) throw schema("附件回读");
  }

  private custom = (path: string, data: unknown, param = "requestParamStr") => this.post(path, { [param]: JSON.stringify(data) });
  private async post(path: string, params: Record<string, string>): Promise<Row> {
    const res = await ehallFetch(this.fetch, new URL(path, BASE), {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-requested-with": "XMLHttpRequest", referer: this.referer },
      body: new URLSearchParams(params).toString(),
    }, "个人资料");
    const v = JSON.parse(await res.text()) as Row;
    if ((v.returnCode !== undefined && v.returnCode !== "#E000000000000") || (v.code !== undefined && String(v.code) !== "0")) {
      throw new AppError("REMOTE_UNAVAILABLE", String(v.description ?? v.msg ?? "个人资料请求失败"));
    }
    return v;
  }
}

const visible = (c: Control) => !c.hidden && !c["form.hidden"] && !c.readonly && !c["form.readonly"];
const schema = (part: string) => new AppError("REMOTE_SCHEMA_CHANGED", `个人资料接口结构已变化：${part}`);
const str = (r: Row, k: string) => { if (typeof r[k] !== "string" || !r[k]) throw schema(k); return r[k] as string; };
const matches = (actual: Row, expected: Row) =>
  Object.entries(expected).filter(([k]) => !k.endsWith("_DISPLAY") && k !== "TYPE" && k !== "NRDM").every(([k, v]) => String(actual[k] ?? "") === String(v ?? ""));
