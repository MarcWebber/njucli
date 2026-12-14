import { AppError } from "../../../src/core/errors.js";
import type { FetchLike } from "../../../src/core/types.js";
import { ehallFetch, ehallJson, field, type Row } from "./emap.js";

const BASE = "https://ehallapp.nju.edu.cn/gsapp/sys/";
const APPS = {
  grades: { id: "5094115980385668", root: "wdcjapp" },
  exams: { id: "5051542166524964", root: "wdksapp" },
  schedule: { id: "4979568947762216", root: "wdkbapp" },
  plan: { id: "5006012186614764", root: "wdpyfaapp" },
} as const;
type AppName = keyof typeof APPS;

export class GraduateAcademicClient {
  constructor(private readonly fetch: FetchLike) {}

  async grades(termId?: string) {
    await this.prepare("grades");
    const form = new URLSearchParams({ pageNumber: "1", pageSize: "1000" });
    if (termId?.trim()) form.set("querySetting", JSON.stringify([cond("XNXQDM", termId.trim())]));
    return (await this.rows("grades", "modules/wdcj/xscjcx.do", "xscjcx", form)).map((r) => ({
      term: field(r, "XNXQDM_DISPLAY"), courseCode: req(r, "KCDM"), courseName: req(r, "KCMC"), category: field(r, "KCLBMC"),
      credits: num(r, "XF"), score: field(r, "CJXSZ"), passed: bool(r, "SFJG"),
    }));
  }

  async exams(termId?: string) {
    const sid = await this.studentId();
    await this.prepare("exams");
    const { datas: terms } = await this.json<{ datas: Row[] }>(this.url("exams", "modules/ksxxck/getXnxqList.do"));
    const selected = termId?.trim() || field(terms[0], "DM");
    if (!selected) throw new AppError("NOT_FOUND", "没有可查询的考试学期");
    const common = [cond("XNXQDM", selected), cond("SFFBKSAP", "1"), cond("XH", sid)];
    const [exams, assessments] = await Promise.all([this.examRows("wdksxxcx", "notEqual", common), this.examRows("wdkckcxxcx", "equal", common)]);
    return [...exams.map((r) => exam(r, selected, "exam")), ...assessments.map((r) => exam(r, selected, "assessment"))];
  }

  async schedule(termId?: string) {
    await this.prepare("schedule");
    const terms = await this.rows("schedule", "modules/xskcb/kfdxnxqcx.do", "kfdxnxqcx", new URLSearchParams());
    const sel = termId?.trim() ? terms.find((t) => field(t, "XNXQDM") === termId.trim()) : terms[0];
    if (!sel) throw new AppError("NOT_FOUND", `没有可查询的课表学期${termId ? `：${termId}` : ""}`);
    const id = req(sel, "XNXQDM");
    const rows = await this.rows("schedule", "modules/xskcb/xspkjgcx.do", "xspkjgcx", new URLSearchParams({ XNXQDM: id, XH: "" }));
    return {
      term: { id, name: req(sel, "XNXQDM_DISPLAY") },
      courses: rows.map((r) => ({
        courseCode: req(r, "KCDM"), courseName: req(r, "KCMC"), className: field(r, "BJMC"),
        teachers: field(r, "JSXM")?.split(/[,，、]/).map((s) => s.trim()).filter(Boolean) ?? [],
        weekday: field(r, "XQ"), period: field(r, "KSJCDM"), timePlace: field(r, "PKSJDD"), location: field(r, "JASMC"), campus: field(r, "XQDM_DISPLAY"),
      })),
    };
  }

  async plan() {
    const sid = await this.studentId();
    await this.prepare("plan");
    const planId = req((await this.rows("plan", "modules/pyfaxq/gjxhcxdyfadm.do", "gjxhcxdyfadm", new URLSearchParams({ XH: sid })))[0], "FADM");
    const [headers, reqVal, courses] = await Promise.all([
      this.rows("plan", "modules/pyfaxq/facx.do", "facx", new URLSearchParams({ DM: planId })),
      this.post<{ falxdykclbxfyqResults: Row[] }[]>("plan", "modules/pyfaxq/wdFacxPyfakclbxfyqcx.do", new URLSearchParams({ FADM: planId })),
      this.rows("plan", "modules/pyfaxq/pyfakcxxcx.do", "pyfakcxxcx", new URLSearchParams({ setting: JSON.stringify([{ name: "FADM", value: planId }]), pageNumber: "1", pageSize: "1000" })),
    ]);
    const h = headers[0];
    return {
      planId, name: field(h, "FAMC"), gradeYear: field(h, "NJDM"), departmentCode: field(h, "YXDM"),
      requirements: reqVal[0]!.falxdykclbxfyqResults.map((r) => ({ category: req(r, "KCLBDM_DISPLAY"), minimumCredits: num(r, "ZDXF"), maximumCredits: num(r, "ZGXF") })),
      courses: courses.map((r) => ({
        courseCode: req(r, "KCDM"), courseName: req(r, "KCMC"), category: field(r, "KCLBDM_DISPLAY"), college: field(r, "KKDW_DISPLAY"),
        hours: num(r, "XS"), credits: num(r, "XF"), suggestedTerm: field(r, "XNXQDM_DISPLAY"), required: field(r, "SFXWK_DISPLAY"), note: field(r, "BZ"),
      })),
    };
  }

  private examRows = (action: "wdksxxcx" | "wdkckcxxcx", builder: "equal" | "notEqual", common: Row[]) =>
    this.rows("exams", `modules/ksxxck/${action}.do`, action, new URLSearchParams({
      pageNumber: "1", pageSize: "500", querySetting: JSON.stringify([...common, { ...cond("KSAPWID", null), builder }]),
    }));

  private async studentId(): Promise<string> {
    await this.prepare("schedule");
    const u = this.url("schedule", "wdkcb/initXsxx.do");
    u.search = new URLSearchParams({ XH: "" }).toString();
    return req((await this.json<{ data: Row[] }>(u)).data[0], "XH");
  }

  private async prepare(name: AppName) {
    await ehallFetch(this.fetch, `https://ehall.nju.edu.cn/appShow?appId=${APPS[name].id}`, undefined, "EHall 教务");
    await ehallFetch(this.fetch, this.url(name, "*default/index.do"), undefined, "EHall 教务");
  }
  private rows = (app: AppName, path: string, action: string, form: URLSearchParams) =>
    this.post<{ datas: Record<string, { rows: Row[] }> }>(app, path, form).then((v) => v.datas[action]!.rows);
  private post = <T>(app: AppName, path: string, form: URLSearchParams) => this.json<T>(this.url(app, path), {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded; charset=UTF-8", "x-requested-with": "XMLHttpRequest" }, body: form.toString(),
  });
  private url = (app: AppName, path: string) => new URL(`${APPS[app].root}/${path}`, BASE);
  private json = <T>(url: string | URL, init?: RequestInit) => ehallJson<T>(this.fetch, url, init, "EHall 教务");
}

const exam = (r: Row, termId: string, kind: "exam" | "assessment") => ({
  kind, termId, courseCode: field(r, "KCDM"), courseName: req(r, "KCMC"), date: field(r, "KSRQ"),
  startsAt: field(r, "KSSJ"), endsAt: field(r, "JSSJ"), location: field(r, "JASMC"), seat: field(r, "ZWH"),
});
const cond = (name: string, value: string | null): Row => ({ name, caption: name, builder: "equal", linkOpt: "AND", value });
function req(row: Row | undefined, key: string): string {
  const r = field(row, key);
  if (r === null) throw new AppError("REMOTE_SCHEMA_CHANGED", `EHall 教务接口结构已变化：${key}`);
  return r;
}
const num = (r: Row | undefined, k: string) => { const v = field(r, k); return v === null ? null : Number(v); };
const bool = (r: Row | undefined, k: string) => { const v = field(r, k); return v === null ? null : v === "1" || v === "true"; };
