import { load } from "cheerio";
import type { SkillRuntime } from "../../../src/app/runtime.js";
import { AppError } from "../../../src/core/errors.js";
import { saveFile } from "../../../src/core/fs.js";
import type { FetchLike, FetchResponse } from "../../../src/core/types.js";

const BASE = "https://youth.nju.edu.cn/tw/";
interface YouthMenu { id: string; name: string; type: string; urlN: string }
interface Context { userId: string; name: string; departmentName: string; anonymous: boolean; menus: YouthMenu[] }
export type YouthRow = Record<string, unknown> & { id: string | number };
export interface YouthPage<T = YouthRow> { page: number; size: number; total: number; items: T[] }
export interface YouthListOptions { page?: number | undefined; size?: number | undefined; query?: string | undefined; year?: string | undefined }
export const ACTIVITY_STATES = ["all", "recruiting", "ongoing", "ended"] as const;
export type ActivityState = (typeof ACTIVITY_STATES)[number];
const STATE_QUERY: Record<ActivityState, string> = { all: "all", recruiting: "zmz", ongoing: "jxz", ended: "yjs" };
export const AWARD_KINDS = ["team", "report", "student", "advisor", "volunteer"] as const;
export type AwardKind = (typeof AWARD_KINDS)[number];
export interface YouthDocument { url: string; fields: Array<{ label: string; value: string }>; text: string; links: Array<{ text: string; url: string }> }
interface Envelope<T> { code: number; msg: string | null; data: T; extend: Record<string, unknown>; count: number; pageIndex: number; pageSize: number }
interface ActivityRow extends YouthRow { mc: string; xn: { id: string } | null; xm: { ssxy: { mc: string } }; hddd: string; hdks: string | null; hdjs: string | null; bmks: string | null; bmjs: string | null; dqrsfybm: boolean; currentState: { id: string } | null }
interface RegistrationRow extends YouthRow { hd: ActivityRow; shzt: { label: string }; fwzsc: number; fwsc: number; jtsc: number; pxsc: number; pj: string | null; pjxj: number | null }

export type YouthServices = ReturnType<typeof createYouthServices>;

export function createYouthServices({ withBrowser }: SkillRuntime) {
  const run = <T>(op: (client: YouthClient) => Promise<T>): Promise<T> => {
    let client: YouthClient;
    return withBrowser("youth", () => op(client), async (s) => (client = new YouthClient(s.request)).restoreSession());
  };
  return { run, identity: () => run((c) => c.identity()) };
}

export class YouthClient {
  private context: Context | undefined;
  constructor(private readonly fetch: FetchLike) {}

  async hasSession(): Promise<boolean> {
    const value = await this.json<string>(new URL("ctx", BASE), form({}));
    const ctx = JSON.parse(Buffer.from(value.data, "base64").toString("utf8")) as Context;
    if (!ctx || typeof ctx.anonymous !== "boolean" || (!ctx.anonymous && !ctx.userId?.trim())) {
      throw new AppError("REMOTE_SCHEMA_CHANGED", "青年平台身份响应缺少已确认的本人学号");
    }
    this.context = ctx.anonymous ? undefined : ctx;
    return !ctx.anonymous;
  }

  async restoreSession(): Promise<boolean> {
    const res = await this.fetch(BASE);
    if (!res.ok) throw new Error(`青年平台登录返回 HTTP ${res.status}`);
    return new URL(res.url).hostname !== "authserver.nju.edu.cn" && this.hasSession();
  }

  async profile() {
    const ctx = await this.ctx();
    return { studentId: ctx.userId, name: ctx.name, department: ctx.departmentName, volunteer: await this.document("zyz/grzl/create", "/zyz/grzl/create") };
  }
  identity = async () => ({ studentId: (await this.ctx()).userId });
  menus = async () => (await this.ctx()).menus.filter((m) => m.urlN).map((m) => ({ name: m.name, path: m.urlN, url: new URL(m.urlN.replace(/^\//, ""), BASE).href }));
  years = async () => (await this.json<Array<{ value: string; label: string }>>(await this.url("common/selector", "/zyz/wdhd", { clazz: "Xn", valueField: "id", labelField: "mc" })))
    .data.map((r) => ({ id: r.value, name: r.label }));
  hours = async (year = "") => {
    const v = await this.json<null>(await this.url("zyz/wdhd/fwsc", "/zyz/wdhd", { xnid: year }), form({}));
    return { year: year || null, hours: Number(v.extend.fwzsc), activities: Number(v.extend.cjhds) };
  };

  async activities(opts: YouthListOptions & { mine?: boolean | undefined; state?: ActivityState | undefined } = {}) {
    const result = await this.list<ActivityRow | RegistrationRow>(opts.mine ? "zyz/wdhd" : "zyz/hdzx", opts, {
      queryType: opts.mine ? "all" : STATE_QUERY[opts.state ?? "recruiting"], xmmc: opts.query ?? "", xn: opts.year ?? "",
    });
    return { ...result, items: result.items.map((row) => {
      const reg = opts.mine ? row as RegistrationRow : undefined, act = reg ? reg.hd : row as ActivityRow, rec = reg && act.currentState?.id === "99";
      return {
        id: String(act.id), name: act.mc, year: act.xn?.id ?? null, organizer: act.xm.ssxy.mc, location: act.hddd,
        startsAt: act.hdks, endsAt: act.hdjs, registrationStartsAt: act.bmks, registrationEndsAt: act.bmjs,
        enrolled: reg ? true : act.dqrsfybm, registrationId: reg ? String(reg.id) : null, registrationStatus: reg?.shzt.label ?? null,
        hours: rec ? reg.fwzsc : null, serviceHours: rec ? reg.fwsc : null, travelHours: rec ? reg.jtsc : null, trainingHours: rec ? reg.pxsc : null,
        url: new URL(`zyz/hdzx/${act.id}/update?view=true`, BASE).href,
      };
    }) };
  }

  activity = (id: string) => this.document(`zyz/hdzx/${encodeURIComponent(id)}/update`, "/zyz/hdzx", { view: "true" });

  async enroll(id: string, input: { understanding: string; strengths: string; qq: string; password?: string | undefined }) {
    await this.json(await this.url("zyz/hdzx/bm", "/zyz/hdzx", { hdid: id, mm: input.password ?? "" }), form({ bhdrs: input.understanding, zwys: input.strengths, qq: input.qq }));
    const row = (await this.allRows((page) => this.activities({ mine: true, page }))).find((i) => i.id === id);
    if (!row) throw new Error("活动报名已提交，但我的活动中未找到对应记录");
    return row;
  }

  async cancel(registrationId: string) {
    await this.json(await this.url("zyz/wdhd/qxbm", "/zyz/wdhd", { id: registrationId }), form({}));
    if ((await this.allRows((page) => this.activities({ mine: true, page }))).some((r) => r.registrationId === registrationId)) {
      throw new Error("取消报名已提交，但我的活动中仍存在该记录");
    }
    return { registrationId, cancelled: true as const };
  }

  async rate(registrationId: string, stars: number, comment: string) {
    await this.json(await this.url("zyz/wdhd/hdpj", "/zyz/wdhd"), form({ id: registrationId, pjxj: stars, pj: comment }));
    const row = (await this.allRows((page) => this.list<RegistrationRow>("zyz/wdhd", { page }, { queryType: "all" }))).find((i) => String(i.id) === registrationId);
    if (!row || row.pjxj !== stars || row.pj !== comment) throw new Error("活动评价已提交，回读结果未匹配");
    return { registrationId, stars, comment };
  }

  teams = (opts: YouthListOptions = {}) => this.list("zyz/tdzz", opts, { mc: opts.query ?? "", "mc.op": "ILIKE" });
  team = (id: string) => this.document(`zyz/tdzz/${encodeURIComponent(id)}`, "/zyz/tdzz");
  trainings = (opts: YouthListOptions = {}) => this.list("zyz/pxgl/bm", opts, { mc: opts.query ?? "", "mc.op": "ILIKE" });
  enrollTraining = (id: string) => this.trainingReg(id, true);
  cancelTraining = (id: string) => this.trainingReg(id, false);
  categories = (opts: YouthListOptions = {}) => this.list("xssq/xssq", opts);
  applications = (opts: YouthListOptions = {}) => this.list("xssq/wdsq", opts, { queryType: "all" });
  application = (id: string) => this.document(`xssq/wdsq/${encodeURIComponent(id)}/update`, "/xssq/wdsq", { view: "true" });
  transcript = async (opts: YouthListOptions = {}) =>
    this.list("xssq/zxsck/sqmx", opts, { xh: (await this.ctx()).userId, mc: opts.query ?? "", "mc.op": "ILIKE" }, "/xssq/zxsck");
  exportTranscript = async (output: string) => {
    const res = await this.request(await this.url("xssq/zxsck/sqmx/export", "/xssq/zxsck", { xh: (await this.ctx()).userId, ids: "" }));
    if (!res.headers.get("content-disposition")) throw new Error("青年平台未返回成绩单下载文件");
    return saveFile(output, new Uint8Array(await res.arrayBuffer()));
  };
  courses = (opts: YouthListOptions = {}) => this.list("kcgl/xxzx", opts);
  courseGrades = (opts: YouthListOptions = {}) => this.list("kcgl/cjcx", opts);
  course = (id: string) => this.document("kcgl/xxzx/view", "/kcgl/xxzx", { kcid: id });
  practices = (opts: YouthListOptions = {}) => this.list("shsj/wdshsj", opts);
  practiceTeams = (opts: YouthListOptions = {}) => this.list("shsj/sjzx", opts, { tdmc: opts.query ?? "", xn: opts.year ?? "" });
  practiceResources = (opts: YouthListOptions = {}) => this.list("shsj/sjzlk", opts, { tdmc: opts.query ?? "", "tdmc.op": "ILIKE", "sz.xn.id": opts.year ?? "", "sz.xn.id.op": "EQ" });
  practiceJournals = (opts: YouthListOptions = {}) => this.list("shsj/rj", opts);
  practice = (id: string) => this.document(`shsj/wdshsj/${encodeURIComponent(id)}/update`, "/shsj/wdshsj", { view: "true" });
  practiceTeam = (id: string) => this.document(`shsj/sjzx/${encodeURIComponent(id)}`, "/shsj/sjzx");
  practiceResource = (id: string) => this.document(`shsj/sjzlk/${encodeURIComponent(id)}/update`, "/shsj/sjzlk", { view: "true" });

  async clubs(opts: YouthListOptions & { mine?: boolean | undefined; category?: string | undefined; stars?: string | undefined; department?: string | undefined } = {}): Promise<YouthPage> {
    const v = await this.json<YouthRow[]>(await this.url("st/qxstqk/loadData", "/st/qxstqk"), form({
      tab: opts.mine ? "mine" : "all", lb: opts.category ?? "", xj: opts.stars ?? "", dw: opts.department ?? "", page: opts.page ?? 1, limit: opts.size ?? 20,
    }));
    return { page: v.pageIndex, size: v.pageSize, total: v.count, items: v.data };
  }

  club = (id: string) => this.document("st/qxstqk/view", "/st/qxstqk", { id });
  jobs = (opts: YouthListOptions & { mine?: boolean | undefined } = {}) => this.list(opts.mine ? "sxgw/wdgw" : "sxgw/gwzx", opts, { queryType: "all", mc: opts.query ?? "" });
  recruitments = (opts: YouthListOptions & { mine?: boolean | undefined } = {}) => this.list(opts.mine ? "xsgb/wdbm" : "xsgb/zmzx", opts, { queryType: "all" });
  tickets = (opts: YouthListOptions & { mine?: boolean | undefined } = {}) => this.list(opts.mine ? "dzp/wdpq" : "dzp/pwzx", opts, { queryType: "all", mc: opts.query ?? "" });
  awards = (kind: AwardKind, opts: YouthListOptions = {}) => this.list({ team: "shsj/yxtd", report: "shsj/yxbg", student: "shsj/yxxs", advisor: "shsj/yxzdls", volunteer: "zyzpy/grsq" }[kind], opts);
  projects = (opts: YouthListOptions = {}) => this.list("kcss/sb", opts);
  complaints = (opts: YouthListOptions = {}) => this.list("zyz/wqts", opts);

  private async trainingReg(id: string, enrolled: boolean): Promise<YouthRow> {
    await this.json(await this.url(`zyz/pxgl/bm/${enrolled ? "saveBm" : "qxBm"}`, "/zyz/pxgl/bm"), form({ id }));
    const row = (await this.allRows((page) => this.trainings({ page }))).find((i) => String(i.id) === id);
    if (!row || row.bmzt !== enrolled) throw new Error("培训报名操作已提交，回读结果未匹配");
    return row;
  }

  private async allRows<T>(read: (page: number) => Promise<YouthPage<T>>): Promise<T[]> {
    const res = await read(1), rows = [...res.items];
    for (let page = 2; page <= Math.ceil(res.total / res.size); page++) rows.push(...(await read(page)).items);
    return rows;
  }

  private async list<T = YouthRow>(path: string, opts: YouthListOptions, params: Record<string, string> = {}, menu = `/${path}`): Promise<YouthPage<T>> {
    const v = await this.json<T[]>(await this.url(`${path}/ajaxList`, menu, { page: String(opts.page ?? 1), limit: String(opts.size ?? 20), ...params }));
    return { page: v.pageIndex, size: v.pageSize, total: v.count, items: v.data };
  }

  private async document(path: string, menu: string, params: Record<string, string> = {}): Promise<YouthDocument> {
    const res = await this.request(await this.url(path, menu, params));
    return parseDoc(await res.text(), new URL(path, BASE).href);
  }

  private async ctx(): Promise<Context> {
    if (!this.context && !await this.hasSession()) throw new AppError("AUTH_REQUIRED", "青年平台尚未登录", { authCommand: "njucli auth login youth" });
    return this.context!;
  }

  private async url(path: string, menuPath: string, params: Record<string, string> = {}): Promise<URL> {
    const menu = (await this.ctx()).menus.find((i) => i.urlN === menuPath && i.type === "PC"), url = new URL(path, BASE);
    url.search = new URLSearchParams(params).toString();
    if (menu) url.searchParams.set(".me", Buffer.from(menu.id).toString("base64"));
    return url;
  }

  private async json<T>(url: URL, init?: RequestInit): Promise<Envelope<T>> {
    const v = JSON.parse(await (await this.request(url, init)).text()) as Envelope<T>;
    if (v.code !== 0) throw new Error(`青年平台：${v.msg ?? `错误码 ${v.code}`}`);
    return v;
  }

  private async request(url: URL, init?: RequestInit): Promise<FetchResponse> {
    const res = await this.fetch(url, init);
    if (new URL(res.url).hostname === "authserver.nju.edu.cn" || res.status === 401) throw new AppError("AUTH_REQUIRED", "青年平台会话已失效", { authCommand: "njucli auth login youth" });
    if (!res.ok) throw new Error(`青年平台返回 HTTP ${res.status}`);
    return res;
  }
}

const form = (values: Record<string, string | number>): RequestInit => ({
  method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-requested-with": "XMLHttpRequest" },
  body: new URLSearchParams(Object.entries(values).map(([k, v]) => [k, String(v)])).toString(),
});

function parseDoc(html: string, url: string): YouthDocument {
  const $ = load(html);
  $("script, style, button, .layui-btn-group").remove();
  const fields: YouthDocument["fields"] = [];
  $(".layui-form-label").each((_, el) => {
    const box = $(el).parent(), ctrl = box.find("input, textarea, select").first();
    const val = ctrl.is("select") ? (ctrl.find("option[selected]").text() || ctrl.find("option").first().text())
      : ctrl.is("input") ? (ctrl.attr("type") === "checkbox" ? (ctrl.attr("checked") !== undefined ? "是" : "否") : ctrl.attr("value") ?? "")
      : ctrl.is("textarea") ? ctrl.text() : box.find(".layui-input-inline, .layui-input-block").text();
    fields.push({ label: $(el).text().trim().replace(/[：:]$/, ""), value: val.trim() });
  });
  const links: YouthDocument["links"] = [];
  $("a[href]").each((_, a) => { const h = $(a).attr("href")!; if (!/^(javascript:|#)/i.test(h)) links.push({ text: $(a).text().trim(), url: new URL(h, url).href }); });
  $("input").each((_, el) => { const i = $(el); i.replaceWith(i.attr("type") === "hidden" ? "" : i.attr("value") ?? ""); });
  $("select").each((_, el) => { const s = $(el); s.replaceWith(s.find("option[selected]").text() || s.find("option").first().text()); });
  $("br").replaceWith("\n"); $("div, p, tr, blockquote").append("\n");
  return { url, fields, text: $("body").text().split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n"), links };
}
