import { load, type CheerioAPI } from "cheerio";
import type { AccountRecord } from "../../../src/account/types.js";
import type { SkillRuntime } from "../../../src/app/runtime.js";
import { type BrowserSession, withBrowserSession } from "../../../src/auth/browser-session.js";
import type { AuthSessionDriver } from "../../../src/auth/types.js";
import { parseCampusDate } from "../../../src/core/dates.js";
import { AppError } from "../../../src/core/errors.js";
import { saveFile } from "../../../src/core/fs.js";
import { requiredText } from "../../../src/core/guards.js";
import type { FetchLike, FetchResponse } from "../../../src/core/types.js";

const HOST = "selearning.nju.edu.cn", SE_BASE = `https://${HOST}`, STATES = ["draft", "submitted", "reopened"] as const;
export interface SeCourseSummary { courseId: string; name: string; url: string }
export interface SeParticipantPage { courseId: string; page: number; nextPage: number | null; items: Array<{ userId: string; name: string; url: string; roles: string; groups: string }> }
export interface SeCourse { courseId: string; name: string; sections: Array<{ name: string; activities: Array<{ activityId: string; type: string; name: string; url: string }> }> }
export interface SeAssignment {
  activityId: string; courseId: string; name: string; url: string; instructions: string; state: "not-submitted" | typeof STATES[number];
  submissionStatus: string | null; gradingStatus: string | null; dueAt: string | null; modifiedAt: string | null;
  attachments: Array<{ name: string; url: string }>; submittedFiles: Array<{ name: string; url: string }>;
}
export interface SeGrade { item: string; weight: string | null; grade: string | null; range: string | null; percentage: string | null; feedback: string | null; contribution: string | null }
export type SeServices = ReturnType<typeof createSeServices>;

async function hasSeSession(s: BrowserSession): Promise<boolean> {
  const res = await s.request(`${SE_BASE}/my/`);
  if (res.status === 401 || res.status === 403) return false;
  if (!res.ok) throw new Error(`SE 登录检查返回 HTTP ${res.status}`);
  const u = new URL(res.url), $ = load(await res.text());
  return u.hostname === HOST && u.pathname === "/my/" && $('a[href*="/login/logout.php"]').length > 0;
}
async function restoreSeSession(s: BrowserSession): Promise<boolean> {
  if (await hasSeSession(s)) return true;
  const res = await s.request(`${SE_BASE}/login/index.php?authCAS=CAS`);
  if (!res.ok) throw new Error(`SE 登录恢复返回 HTTP ${res.status}`);
  return hasSeSession(s);
}
export const seSessionDriver: AuthSessionDriver = {
  login: (a: AccountRecord) => withBrowserSession(a, false, restoreSeSession),
  probe: (a: AccountRecord) => withBrowserSession(a, true, restoreSeSession),
};

export function createSeServices({ withBrowser }: SkillRuntime) {
  const run = <T>(op: (c: SeClient) => Promise<T>) => withBrowser("se", (s) => op(new SeClient(s.request)));
  return {
    run,
    download: async (activityId: string, fileName: string, path: string, submitted?: boolean) =>
      saveFile(path, await run((c) => c.download(activityId, fileName, submitted))),
  };
}

export class SeClient {
  constructor(private readonly fetch: FetchLike) {}

  async courses(): Promise<SeCourseSummary[]> {
    const { $, response } = await this.page("/my/"), courses = new Map<string, SeCourseSummary>();
    $('a[data-parent-key="mycourses"][href*="/course/view.php?id="]').each((_, el) => {
      const l = $(el), url = abs(l.attr("href"), response.url), courseId = qid(url, "id"), name = txt(l);
      if (name) courses.set(courseId, { courseId, name, url });
    });
    return [...courses.values()];
  }

  async catalog(): Promise<SeCourseSummary[]> {
    const pending = new Set([new URL("/course/index.php", SE_BASE).href]), courses = new Map<string, SeCourseSummary>();
    for (const url of pending) {
      const { $, response } = await this.page(url);
      const empty = $("body").attr("id") === "page-course-index-category" && $('#switchcategory select[name="categoryid"]').val() === new URL(url).searchParams.get("categoryid");
      if (new URL(response.url).pathname !== "/course/index.php" || ($(".course_category_tree").length !== 1 && !empty)) throw new Error("SE 返回的页面不是课程目录");
      for (const c of summaries($, response.url)) courses.set(c.courseId, c);
      $(".course_category_tree .categoryname a[href], .course_category_tree .pagination a[href], .course_category_tree .paging-morelink a[href]").each((_, el) => {
        const href = $(el).attr("href")!;
        if (href.startsWith("#")) return;
        const next = new URL(href, response.url);
        if (next.origin !== SE_BASE || next.pathname !== "/course/index.php") throw new Error("SE 课程目录包含非目录链接");
        next.hash = "";
        if (next.searchParams.get("page") === "0") next.searchParams.delete("page");
        next.searchParams.sort(); pending.add(next.href);
      });
    }
    return [...courses.values()];
  }

  async participants(courseId: string, page = 1): Promise<SeParticipantPage> {
    const u = new URL("/user/index.php", SE_BASE);
    u.search = new URLSearchParams({ id: courseId, page: String(page - 1), perpage: "20" }).toString();
    const { $, response } = await this.page(u.href), target = new URL(response.url);
    if (target.pathname === "/enrol/index.php") throw new AppError("USER_ACTION_REQUIRED", "当前账号没有该课程的名单访问权限");
    if (target.pathname !== "/user/index.php" || target.searchParams.get("id") !== courseId || $("#participants").length !== 1) throw new Error("SE 未返回目标课程名单，或当前账号没有访问权限");
    const items: SeParticipantPage["items"] = [];
    $("#participants tbody tr:not(.emptyrow)").each((_, el) => {
      const r = $(el), l = r.find('th.c0 a[href*="/user/view.php"]').first(), p = new URL(l.attr("href") ?? "", response.url), uid = p.searchParams.get("id"), name = txt(l);
      if (p.origin !== SE_BASE || p.pathname !== "/user/view.php" || p.searchParams.get("course") !== courseId || !uid || !/^\d+$/.test(uid) || !name) throw new Error("SE 课程名单行结构已变化");
      items.push({ userId: uid, name, url: p.href, roles: txt(r.find("td.c1")), groups: txt(r.find("td.c2")) });
    });
    const nextPage = $(".pagination a[href]").toArray().some((el) => {
      const next = new URL($(el).attr("href")!, response.url);
      return next.origin === SE_BASE && next.pathname === "/user/index.php" && next.searchParams.get("id") === courseId && next.searchParams.get("page") === String(page);
    }) ? page + 1 : null;
    return { courseId, page, nextPage, items };
  }

  async search(queryInput: string, page = 1) {
    const u = new URL("/course/search.php", SE_BASE);
    u.search = new URLSearchParams({ search: requiredText(queryInput, "query"), perpage: "20", page: String(page - 1) }).toString();
    const { $, response } = await this.page(u.toString());
    return { page, items: summaries($, response.url) };
  }

  async course(courseIdInput: string): Promise<SeCourse> {
    const courseId = courseIdInput.trim(), { $, response } = await this.page(`/course/view.php?id=${encodeURIComponent(courseId)}`);
    if (new URL(response.url).pathname === "/enrol/index.php") throw new AppError("USER_ACTION_REQUIRED", "尚未加入该 SE 课程", { hint: `运行 njucli se enroll ${courseId}，或在官方页面完成选课` });
    return parseCourse($, response.url, courseId);
  }

  async assignments(courseId?: string, pending = false): Promise<SeAssignment[]> {
    const ids = courseId === undefined ? (await this.courses()).map((c) => c.courseId) : [courseId], out: SeAssignment[] = [];
    for (const id of ids) for (const act of (await this.course(id)).sections.flatMap((s) => s.activities).filter((a) => a.type === "assign")) {
      const a = await this.assignment(act.activityId);
      if (!pending || a.state !== "submitted") out.push(a);
    }
    return out.sort((a, b) => (a.dueAt ?? "~").localeCompare(b.dueAt ?? "~"));
  }

  async assignment(activityIdInput: string): Promise<SeAssignment> {
    const activityId = activityIdInput.trim(), { $, response } = await this.page(`/mod/assign/view.php?id=${encodeURIComponent(activityId)}`), name = txt($("#region-main h2").first());
    if (!name || $(".submissionstatustable").length !== 1) throw new Error("SE 页面不是学生作业状态页");
    const status = new Map<string, string>();
    let state: SeAssignment["state"] | undefined;
    $(".submissionstatustable tr").each((_, r) => {
      const label = txt($(r).find("th").first()).replace(/：$/, ""), cell = $(r).find("td").first();
      if (label) status.set(label, txt(cell));
      if (label === "作业状态") {
        const rem = cell.attr("class")?.split(/\s+/).find((v) => v.startsWith("submissionstatus"))?.slice("submissionstatus".length);
        const known = STATES.find((v) => v === rem);
        if (known) state = known; else if (rem === undefined) state = "not-submitted"; else throw new Error(`未知 SE 提交状态：${rem}`);
      }
    });
    if (!state) throw new Error("SE 作业缺少提交状态");
    const intro = $("#intro").clone();
    intro.find("script,style").remove(); intro.find("br").replaceWith("\n"); intro.find("p,li,div").append("\n");
    return {
      activityId, courseId: qid(abs($('.breadcrumb a[href*="/course/view.php?id="]').first().attr("href"), response.url), "id"),
      name, url: response.url, instructions: intro.text().replace(/[ \t]+/g, " ").replace(/\n\s*\n/g, "\n\n").trim(), state,
      submissionStatus: status.get("作业状态") ?? null, gradingStatus: status.get("评分状态") ?? null,
      dueAt: assignDate(status.get("到期日期")), modifiedAt: status.get("最后修改") ?? null,
      attachments: files($, "#intro a[href*='/pluginfile.php/']", response.url),
      submittedFiles: files($, ".submissionstatustable a[href*='/pluginfile.php/']", response.url),
    };
  }

  async download(activityId: string, fileName: string, submitted = false): Promise<Uint8Array> {
    const a = await this.assignment(activityId), cands = (submitted ? a.submittedFiles : a.attachments).filter((f) => f.name === fileName);
    if (cands.length !== 1) throw new AppError("NOT_FOUND", "没有找到唯一匹配的作业文件");
    const u = new URL(cands[0]!.url); u.searchParams.set("forcedownload", "1");
    const res = await this.req(u.toString());
    if (!/^attachment(?:;|$)/i.test(res.headers.get("content-disposition") ?? "")) throw new Error("SE 未返回附件，未保存文件");
    return new Uint8Array(await res.arrayBuffer());
  }

  async grades(courseIdInput: string): Promise<SeGrade[]> {
    const { $ } = await this.page(`/grade/report/index.php?id=${encodeURIComponent(courseIdInput.trim())}`), items: SeGrade[] = [];
    $("table.user-grade tbody tr").each((_, row) => {
      const r = $(row), item = txt(r.find(".column-itemname").first());
      if (item) items.push({ item, weight: colCell(r, ".column-weight"), grade: colCell(r, ".column-grade"), range: colCell(r, ".column-range"),
        percentage: colCell(r, ".column-percentage"), feedback: colCell(r, ".column-feedback"), contribution: colCell(r, ".column-contributiontocoursetotal") });
    });
    return items;
  }

  async enroll(courseIdInput: string, enrolmentKey?: string): Promise<SeCourseSummary> {
    const courseId = courseIdInput.trim(), { $, response } = await this.page(`/enrol/index.php?id=${encodeURIComponent(courseId)}`);
    const form = $("form").filter((_, el) => $(el).find('input[name="instance"], input[name="sesskey"]').length === 2).first();
    if (form.length === 0) throw new Error("SE 页面没有自助选课表单");
    const pw = form.find('input[name="enrolpassword"]');
    if (pw.length > 0 && !enrolmentKey?.trim()) throw new AppError("USER_ACTION_REQUIRED", "该课程要求选课密钥", { hint: "通过 NJUCLI_SE_ENROLMENT_KEY 环境变量提供密钥后重试" });
    const body = new URLSearchParams();
    form.find('input[type="hidden"][name]').each((_, i) => body.append($(i).attr("name")!, $(i).attr("value") ?? ""));
    if (pw.length > 0) body.set("enrolpassword", enrolmentKey!.trim());
    body.set("submitbutton", form.find('input[name="submitbutton"]').first().attr("value") ?? "将我加入");
    await this.page(abs(form.attr("action"), response.url), { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: body.toString() });
    const mem = await this.page(`/enrol/index.php?id=${encodeURIComponent(courseId)}`);
    const detail = parseCourse(mem.$, mem.response.url, courseId);
    return { courseId, name: detail.name, url: new URL(`/course/view.php?id=${encodeURIComponent(courseId)}`, SE_BASE).toString() };
  }

  async submissionLink(activityIdInput: string) {
    const a = await this.assignment(activityIdInput);
    return { activityId: a.activityId, url: new URL(`/mod/assign/view.php?id=${a.activityId}&action=editsubmission`, SE_BASE).toString() };
  }

  private async page(path: string, init?: RequestInit) {
    const response = await this.req(path, init), $ = load(await response.text());
    if ($(".errorbox, .alert-danger, .invalid-feedback").filter((_, el) => txt($(el)).length > 0).length) throw new Error("SE 返回错误页面，请在官方页面核对结果");
    return { $, response };
  }

  private async req(path: string, init?: RequestInit): Promise<FetchResponse> {
    const url = new URL(path, SE_BASE), res = await this.fetch(url, { ...init, redirect: init?.method === "POST" ? "manual" : "follow" });
    if (init?.method === "POST" && [301, 302, 303].includes(res.status)) return this.req(new URL(res.headers.get("location")!, url).href);
    const target = new URL(res.url);
    if (target.hostname === "authserver.nju.edu.cn" || target.pathname === "/login/index.php" || res.status === 401 || res.status === 403) {
      throw new AppError("AUTH_REQUIRED", "SE 会话未登录或已经失效", { authCommand: "njucli auth login se" });
    }
    if (!res.ok) throw new Error(`SE 返回 HTTP ${res.status}`);
    return res;
  }
}

function summaries($: CheerioAPI, base: string): SeCourseSummary[] {
  return $(".coursebox").toArray().map((el) => {
    const l = $(el).find('.coursename a[href*="/course/view.php"]').first(), u = new URL(l.attr("href") ?? "", base), cid = u.searchParams.get("id"), name = txt(l);
    if (u.origin !== SE_BASE || u.pathname !== "/course/view.php" || !cid || !/^\d+$/.test(cid) || !name) throw new Error("SE 课程目录条目结构已变化");
    return { courseId: cid, name, url: u.href };
  });
}
function parseCourse($: CheerioAPI, url: string, courseId: string): SeCourse {
  if (new URL(url).pathname !== "/course/view.php" || qid(url, "id") !== courseId || $("li.section[data-sectionid]").length === 0) throw new Error("SE 返回的页面不是目标课程");
  const sections: SeCourse["sections"] = [];
  $("li.section[data-sectionid]").each((_, sec) => {
    const cur = $(sec), activities: SeCourse["sections"][number]["activities"] = [];
    cur.find("li.activity[id^='module-']").each((_, act) => {
      const a = $(act), l = a.find(".activityinstance a[href]").first();
      if (!l.length) return;
      const m = a.attr("id")?.match(/^module-(\d+)$/), type = [...(a.attr("class")?.split(/\s+/) ?? [])].find((v) => v.startsWith("modtype_"))?.slice(8);
      if (!m?.[1] || !type) return;
      const nn = l.find(".instancename").first().clone(); nn.find(".accesshide").remove();
      activities.push({ activityId: m[1], type, name: txt(nn.length > 0 ? nn : l), url: abs(l.attr("href"), url) });
    });
    sections.push({ name: txt(cur.find(".sectionname").first()) || "未命名章节", activities });
  });
  const name = txt($(".page-header-headings h1, #page-header h1, h1").first());
  if (!name) throw new Error("SE 课程页缺少标题");
  return { courseId, name, sections };
}
function files($: CheerioAPI, sel: string, base: string) {
  const m = new Map<string, { name: string; url: string }>();
  $(sel).each((_, el) => { const l = $(el), url = abs(l.attr("href"), base); m.set(url, { name: txt(l) || new URL(url).pathname.split("/").pop() || "附件", url }); });
  return [...m.values()];
}
const colCell = (r: ReturnType<CheerioAPI>, sel: string) => { const v = txt(r.find(sel).first()); return v && v !== "-" ? v : null; };
const txt = (el: ReturnType<CheerioAPI>) => el.text().replace(/\s+/g, " ").trim();
const abs = (v: string | undefined, base: string) => new URL(v!, base).toString();
const qid = (url: string, n: string) => new URL(url).searchParams.get(n)!;
function assignDate(v: string | undefined): string | null {
  if (v === undefined) return null;
  const m = v.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日\s+\S+\s+(\d{2}:\d{2})$/);
  if (!m) throw new Error("SE 截止时间格式已变化");
  return `${parseCampusDate(`${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`)}T${m[4]}:00+08:00`;
}
