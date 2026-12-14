import { join } from "node:path";
import { z } from "zod";
import { AppError } from "../../../src/core/errors.js";
import { readJsonFile, writeJsonFile } from "../../../src/core/fs.js";
import type { FetchLike } from "../../../src/core/types.js";
import { ehallFetch, field, switchXxfwRole, type Row } from "./emap.js";

const APP_ID = "6092355728536569", BASE = "https://ehallapp.nju.edu.cn/xxfw/sys/yjsjjrlfxappnju/", ENTRY = `https://ehall.nju.edu.cn/appShow?appId=${APP_ID}`;
const text = (max: number) => z.string().trim().min(1).max(max);
const stopSchema = z.strictObject({ from: z.iso.date(), to: z.iso.date(), destination: text(200), address: text(900), transport: text(40), serviceNumber: text(40).optional() });
export const tripInputSchema = z.strictObject({
  holidayId: text(40).optional(), stayOnCampus: z.boolean(),
  phone: text(300).optional(), emergencyContact: text(90).optional(), emergencyPhone: text(40).optional(),
  onCampus: z.boolean().optional(), residence: text(300).optional(),
  trips: z.array(z.strictObject({ stops: z.array(stopSchema).min(1), returnTransport: text(40).optional() })).default([]),
});
type Choice = { id: string; name: string };
type Contacts = { phone: string | null; emergencyContact: string | null; emergencyPhone: string | null; onCampus: boolean | null; residence: string | null };
type Model = { name: string; controls: { name: string; url?: string }[] };

/** 研究生节假日离返校登记，复用 ehall 认证会话。 */
export class EHallTripClient {
  private referer = new URL("*default/index.do", BASE).href;
  private userId = "";
  private readonly metadataPath: string;
  constructor(private readonly fetch: FetchLike, configDir: string) { this.metadataPath = join(configDir, "ehall.json"); }

  trip = async () => (await this.prepare()).context;

  async submitTrip(input: z.infer<typeof tripInputSchema>, dryRun = false) {
    const { context, models } = await this.prepare();
    if (context.status !== "open" || !context.holiday) {
      throw new AppError("USER_ACTION_REQUIRED", context.status === "submitted" ? "本假期已有登记，请先查看 ehall trip 的结果" : "当前没有开放的行程登记");
    }
    const holiday = context.holiday;
    if (input.holidayId !== undefined && input.holidayId !== holiday.id) throw new AppError("INVALID_INPUT", "填报假期已变化，请重新运行 ehall trip");
    const contacts: Contacts = {
      phone: input.phone ?? context.defaults.phone, emergencyContact: input.emergencyContact ?? context.defaults.emergencyContact,
      emergencyPhone: input.emergencyPhone ?? context.defaults.emergencyPhone, onCampus: input.onCampus ?? context.defaults.onCampus, residence: input.residence ?? context.defaults.residence,
    };
    const missing = missingContacts(contacts);
    if (missing.length) throw new AppError("INVALID_INPUT", `请补充：${missing.join("、")}`, { details: { missing } });
    if (input.stayOnCampus === (input.trips.length > 0)) throw new AppError("INVALID_INPUT", "全程留校时不填写 trips；离校时至少填写一段 trips");
    const regions = input.trips.length ? await this.dictionary(models, "xsdjqxmxbd", "BY3") : [];
    const trips = input.trips.map((trip) => {
      const stops = trip.stops.map((s) => ({
        ...s, destination: choose(regions.filter((r) => r.isParent === 0 || (typeof r.pId === "string" && r.pId !== "")), s.destination, "目的地"),
        transport: choose(context.transportOptions, s.transport, "交通工具"),
      })).sort((a, b) => a.from.localeCompare(b.from));
      for (const [i, s] of stops.entries()) if (s.from > s.to || (i > 0 && s.from <= stops[i - 1]!.to)) throw new AppError("INVALID_INPUT", "行程开始日期须不晚于结束日期，各段日期不能重叠");
      return { from: stops[0]!.from, to: stops.at(-1)!.to, stops, returnTransport: trip.returnTransport ? choose(context.transportOptions, trip.returnTransport, "返校交通工具") : null };
    }).sort((a, b) => a.from.localeCompare(b.from));
    for (let i = 1; i < trips.length; i++) if (trips[i]!.from <= trips[i - 1]!.to) throw new AppError("INVALID_INPUT", "多次离返校的日期不能重叠");
    const plan = { holiday, stayOnCampus: input.stayOnCampus, contacts, trips };
    if (dryRun) return { submitted: false as const, plan };
    await writeJsonFile(this.metadataPath, { userId: this.userId, contacts });

    const common = {
      YL2: input.stayOnCampus ? "1" : "0", YL3: contacts.phone!, JJLXR: contacts.emergencyContact!, JJLXRDH: contacts.emergencyPhone!,
      YL5: contacts.onCampus ? "1" : "0", YL6: contacts.onCampus ? "" : contacts.residence!, JJRDM: holiday.id, DJXN: holiday.year,
    };
    const parents: Row[] = [], registrationIds: string[] = [], expectedDetails = new Map<string, Row[]>();
    let stage = "创建行程编号", mutationStarted = false;
    try {
      for (const trip of trips) {
        stage = "创建行程编号";
        const id = req((await this.query("zdscwid", {}))[0], "WID");
        registrationIds.push(id);
        const details = trip.stops.map((s) => ({ DJBH: id, KSRQ: s.from, JSRQ: s.to, BY3: s.destination.id, XXDZ: s.address, BY1: s.transport.id, BY2: s.serviceNumber ?? "" }));
        expectedDetails.set(id, details);
        for (const d of details) {
          stage = "保存行程明细"; mutationStarted = true;
          const added = await this.post("commoncall/call/T_JJR_DJ_MX-DATAMODEL-ADD.do", { requestParams: JSON.stringify(d), actionType: "DATAMODEL", actionName: "T_JJR_DJ_MX", dataModelAction: "ADD" });
          if (added.resultCode !== "00000") throw schema("明细保存结果");
        }
        stage = "回读行程明细";
        verifyRows(await this.query("xsdjqxmxbd", { DJBH: id }), details);
        parents.push({ ...common, DJBH: id, YL1: trip.from, YJFXRQ: trip.to, YL4: trip.returnTransport?.id ?? "" });
      }
      if (input.stayOnCampus) parents.push(common);
      stage = "提交总登记"; mutationStarted = true;
      if (String((await this.post("modules/holiday/SaveRegister.do", { data: JSON.stringify({ data: parents }) })).code) !== "0") throw schema("登记提交结果");
      stage = "回读总登记";
      const index = await this.custom("getStuIndexPage", {});
      if (index.PAGE !== "YDJ") throw new Error("提交后尚未读到已登记状态");
      const recordId = req(index.SQOBJ as Row, "WID"), current = await this.registration(recordId);
      verifyRows([current], [{ ...common, WID: recordId }]);
      if (!input.stayOnCampus) {
        if (!registrationIds.includes(req(current, "DJBH"))) throw new Error("当前登记不属于本次提交");
        const saved = await this.rows("cxxsdjjjrbddz", { JJRDM: holiday.id, DJXN: holiday.year, XSBH: this.userId });
        for (const parent of parents) {
          const matches = saved.filter((r) => r.DJBH === parent.DJBH);
          if (matches.length !== 1) throw new Error("未能按本次登记编号唯一回读记录");
          const id = req(matches[0], "WID");
          verifyRows([id === recordId ? current : await this.registration(id)], [{ ...parent, WID: id }]);
          verifyRows(await this.query("xsdjqxmxbd", { DJBH: String(parent.DJBH) }), expectedDetails.get(String(parent.DJBH))!);
        }
      }
      return { submitted: true as const, recordId, registrationIds, plan };
    } catch (error) {
      if (!mutationStarted) throw error;
      throw new AppError("REMOTE_UNAVAILABLE", `行程填报在“${stage}”阶段未能确认完成，可能已有数据保存`, {
        hint: "先运行 njucli ehall trip 核对，勿直接重复提交；未关联的明细可凭登记编号在官方页面或联系管理员核查",
        details: { stage, registrationIds, reason: error instanceof Error ? error.message : String(error) }, cause: error,
      });
    }
  }

  async withdrawTrip(confirmed = false) {
    const { context, recordId } = await this.prepare();
    if (context.status !== "submitted" || !recordId) throw new AppError("USER_ACTION_REQUIRED", "当前没有可撤回的已提交假期行程登记");
    if (!confirmed) {
      return {
        withdrawn: false as const, recordId, holiday: context.holiday, records: context.records,
        nextStep: "请向用户确认是否撤回当前假期行程登记；收到明确同意后执行 trip-withdraw --yes。",
      };
    }
    await this.post("modules/holiday/backApply.do", { data: JSON.stringify({ WID: recordId }) });
    const after = await this.custom("getStuIndexPage", {});
    return { withdrawn: true as const, recordId, status: String(after.PAGE ?? "") };
  }

  private async prepare() {
    const landing = await ehallFetch(this.fetch, ENTRY, undefined, "行程登记");
    if (new URL(landing.url).hostname !== new URL(BASE).hostname || !new URL(landing.url).pathname.startsWith(new URL(BASE).pathname)) {
      throw new AppError("AUTH_REQUIRED", "未能进入研究生节假日离返校登记", { hint: "运行 njucli auth login ehall" });
    }
    this.referer = landing.url;
    const meta = (await landing.text()).match(/var pageMeta\s*=\s*(\{[^\n]*\});/);
    if (!meta) throw schema("pageMeta");
    this.userId = req((JSON.parse(meta[1]!) as { params: Row }).params, "userId");
    await switchXxfwRole((p, params) => this.post(p, params), APP_ID, "yjsjjrlfxappnju", "行程登记");
    const index = await this.custom("getStuIndexPage", {});
    if (!["WDJ", "YDJ", "WXDJ"].includes(String(index.PAGE))) throw schema("PAGE");
    const s = index.SZOBJ as Row | undefined;
    const holiday = s ? { id: req(s, "JJRDM"), name: req(s, "JJRMC"), year: req(s, "XN"), from: req(s, "JJRKSRQ"), to: req(s, "JJRJSRQ"), deadline: req(s, "DJJSRQ") } : null;
    const models = (await this.post("modules/register.do", { "*json": "1" })).models as Model[];
    if (!Array.isArray(models)) throw schema("表单模型");
    const basic = (await this.rows("cxxsjbxxdz", { XSBH: this.userId }))[0];
    if (!basic || req(basic, "XH") !== this.userId) throw schema("本人基本信息");
    const recordId = index.PAGE === "YDJ" ? req(index.SQOBJ as Row, "WID") : null;
    const current = recordId ? await this.registration(recordId) : undefined;
    const cache = await readJsonFile<{ userId: string; contacts: Contacts }>(this.metadataPath);
    let defaults = mergeContacts(cache?.userId === this.userId ? cache.contacts : undefined, contactsFrom(basic), contactsFrom(current ?? {}));
    if (missingContacts(defaults).length) {
      const history: Row[] = [];
      for (let page = 1; ; page++) {
        const b = ((await this.post("modules/register/xsdjlsjlbg.do", { pageNumber: String(page), pageSize: "20" })).datas as Record<string, { rows: Row[]; totalSize: number }>).xsdjlsjlbg!;
        if (!Array.isArray(b?.rows) || !Number.isSafeInteger(b.totalSize)) throw schema("历史登记");
        history.push(...b.rows);
        if (history.length >= b.totalSize) break;
        if (!b.rows.length) throw schema("历史登记分页");
      }
      const prev = history.filter((r) => r.XSBH === this.userId).sort((a, b) => req(b, "DJRQ").localeCompare(req(a, "DJRQ")))[0];
      if (prev) defaults = mergeContacts(contactsFrom(await this.registration(req(prev, "WID"))), defaults);
    }
    const records = [];
    if (current) {
      const parents = current.YL2 === "1" ? [current] : await this.rows("cxxsdjjjrbddz", { JJRDM: req(current, "JJRDM"), DJXN: req(current, "DJXN"), XSBH: this.userId });
      for (const p of parents) {
        const registrationId = field(p, "DJBH");
        const stops = current.YL2 === "1" ? [] : await this.query("xsdjqxmxbd", { DJBH: req(p, "DJBH") });
        records.push({
          id: req(p, "WID"), registrationId, stayOnCampus: current.YL2 === "1", from: field(p, "YL1"), to: field(p, "YJFXRQ"), returnTransport: field(p, "YL4_DISPLAY"),
          stops: stops.map((st) => ({ from: req(st, "KSRQ"), to: req(st, "JSRQ"), destination: field(st, "BY3_DISPLAY") ?? req(st, "BY3"),
            address: req(st, "XXDZ"), transport: field(st, "BY1_DISPLAY") ?? req(st, "BY1"), serviceNumber: field(st, "BY2") })),
        });
      }
    }
    const context = {
      status: (index.PAGE === "WDJ" ? "open" : index.PAGE === "YDJ" ? "submitted" : "closed") as "open" | "submitted" | "closed",
      holiday, defaults, missing: missingContacts(defaults), records,
      transportOptions: (await this.dictionary(models, "xsdjqxmxbd", "BY1")).map((r) => ({ id: req(r, "id"), name: req(r, "name") })),
    };
    await writeJsonFile(this.metadataPath, { userId: this.userId, contacts: defaults });
    return { context, models, recordId };
  }

  private async dictionary(models: Model[], model: string, name: string): Promise<(Choice & Row)[]> {
    const path = models.find((m) => m.name === model)?.controls.find((c) => c.name === name)?.url;
    if (!path) throw schema(name);
    const url = new URL(path, BASE);
    if (url.origin !== new URL(BASE).origin || !url.pathname.startsWith("/xxfw/code/")) throw schema("字典地址");
    const rows = ((await this.post(url.href, {})).datas as { code: { rows: (Choice & Row)[] } })?.code?.rows;
    if (!Array.isArray(rows)) throw schema("字典内容");
    return rows;
  }
  private async rows(action: string, params: Record<string, string>) {
    const rows = ((await this.post(`modules/register/${action}.do`, params)).datas as Record<string, { rows: Row[] }>)[action]?.rows;
    if (!Array.isArray(rows)) throw schema(action);
    return rows;
  }
  private custom = async (action: string, params: Row) => (await this.post(`modules/apply/${action}.do`, { data: JSON.stringify(params) })).data as Row;
  private async registration(id: string) {
    const row = (await this.custom("getCurStuApply", { WID: id })).DATA as Row;
    if (req(row, "XSBH") !== this.userId) throw schema("本人登记信息");
    return row;
  }
  private async query(action: string, params: Row) {
    const res = await this.post(`commoncall/callQuery/${action}-MINE-QUERY.do`, { requestParams: JSON.stringify(params), actionType: "MINE", actionName: action, dataModelAction: "QUERY" });
    if (!Array.isArray(res.data)) throw schema(action);
    return res.data as Row[];
  }
  private async post(path: string, params: Record<string, string>): Promise<Row> {
    const res = await ehallFetch(this.fetch, new URL(path, BASE), {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-requested-with": "XMLHttpRequest", referer: this.referer },
      body: new URLSearchParams(params).toString(),
    }, "行程登记");
    const v = JSON.parse(await res.text()) as Row;
    if ((v.code !== undefined && String(v.code) !== "0") || (v.resultCode !== undefined && v.resultCode !== "00000") || (v.returnCode !== undefined && v.returnCode !== "#E000000000000")) {
      throw new AppError("REMOTE_UNAVAILABLE", String(v.msg ?? v.description ?? "行程登记请求失败"));
    }
    return v;
  }
}

const req = (row: Row | undefined, key: string) => { const v = field(row, key); if (!v) throw schema(key); return v; };
const schema = (part: string) => new AppError("REMOTE_SCHEMA_CHANGED", `行程登记接口结构已变化：${part}`);
const contactsFrom = (r: Row): Contacts => ({
  phone: field(r, "YL3"), emergencyContact: field(r, "JJLXR"), emergencyPhone: field(r, "JJLXRDH"),
  onCampus: r.YL5 === "1" ? true : r.YL5 === "0" ? false : null, residence: field(r, "YL6"),
});
const mergeContacts = (...sources: (Contacts | undefined)[]): Contacts =>
  Object.assign(contactsFrom({}), ...sources.map((s) => Object.fromEntries(Object.entries(s ?? {}).filter(([, v]) => v != null && v !== ""))));
const missingContacts = (c: Contacts) =>
  [!c.phone && "phone", !c.emergencyContact && "emergencyContact", !c.emergencyPhone && "emergencyPhone", c.onCampus === null && "onCampus", c.onCampus === false && !c.residence && "residence"].filter((v): v is string => typeof v === "string");
function choose(options: Choice[], value: string, label: string): Choice {
  const exact = options.filter((o) => o.id === value || o.name === value || o.name.split("/").at(-1) === value);
  const m = exact.length ? exact : options.filter((o) => o.name.replaceAll("/", "").includes(value.replaceAll("/", "")));
  if (m.length !== 1) throw new AppError("INVALID_INPUT", `${label}无法唯一匹配：${value}`, { details: { candidates: m.slice(0, 20) } });
  return { id: m[0]!.id, name: m[0]!.name };
}
function verifyRows(actual: Row[], expected: Row[]) {
  if (actual.length !== expected.length || expected.some((r) => actual.filter((i) => Object.entries(r).every(([k, v]) => String(i[k] ?? "") === String(v))).length !== 1)) {
    throw new Error("回读内容与本次填报不一致");
  }
}
