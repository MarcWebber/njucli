import { setTimeout as delay } from "node:timers/promises";
import type { AccountRecord } from "../../../src/account/types.js";
import { withBrowserSession } from "../../../src/auth/browser-session.js";
import type { AuthSessionDriver } from "../../../src/auth/types.js";
import type { FetchLike } from "../../../src/core/types.js";

export const COURSE_SELECTION_KINDS = ["plan", "public"] as const;
export type CourseSelectionKind = typeof COURSE_SELECTION_KINDS[number];
export const COURSE_SELECTION_HOME_URL = "https://yjsxk.nju.edu.cn/yjsxkapp/sys/xsxkapp/index_nju.html";
export const COURSE_SELECTION_LOGOUT_URL = "https://yjsxk.nju.edu.cn/yjsxkapp/sys/xsxkapp/login/auth/logout.do";

const BASE = "https://yjsxk.nju.edu.cn/yjsxkapp/";
const SESSION_PATH = "sys/xsxkapp/xsxkHome/loadPublicInfo_course.do";
const SELECTED_PATH = "sys/xsxkapp/xsxkCourse/loadStdCourseInfo.do";
const SCOPES = {
  plan: { path: "sys/xsxkapp/xsxkCourse/loadFanCourseInfo.do", lx: "2" },
  public: { path: "sys/xsxkapp/xsxkCourse/loadGxkCourseInfo.do", lx: "1" },
} as const;

interface CourseRow { BJDM: string; BJMC: string; KCDM: string; KCMC: string; RKJS: string; KCKKDWMC: string; XQMC: string; SKYYMC: string; XF: number; PKSJDDMS: string }
interface OfferingRow extends CourseRow { DQRS: number; KXRS: number; IS_CONFLICT: 0 | 1 }

export const selectionSessionDriver: AuthSessionDriver = {
  login: (account: AccountRecord) => withBrowserSession(account, false, async (session) => {
    await session.login(COURSE_SELECTION_HOME_URL, (u) => u.hostname === "yjsxk.nju.edu.cn" && u.pathname === "/yjsxkapp/sys/xsxkapp/course_nju.html");
    if (!await new GraduateCourseSelectionClient(session.request).hasSession()) throw new Error("研究生选课登录未完成，请在学校页面手动完成验证码");
    return true;
  }),
  probe: (account: AccountRecord) => withBrowserSession(account, true, (s) => new GraduateCourseSelectionClient(s.request).hasSession()),
  logout: (account: AccountRecord) => withBrowserSession(account, true, async (s) => {
    await (await s.page()).goto(COURSE_SELECTION_LOGOUT_URL, { waitUntil: "domcontentloaded" });
  }),
};

export class GraduateCourseSelectionClient {
  constructor(private readonly fetch: FetchLike) {}

  async hasSession(): Promise<boolean> {
    const res = await this.fetch(new URL(SESSION_PATH, BASE), { method: "GET" });
    if (!res.ok) throw new Error(`研究生选课服务返回 HTTP ${res.status}`);
    const body = await res.text();
    return !isLoginPage(body) && Boolean(idStr((JSON.parse(body) as { loginUserId?: string | number | null }).loginUserId));
  }

  async listAvailable(kind: CourseSelectionKind, query = "", page = 1, pageSize = 20) {
    const v = await this.post<{ datas: OfferingRow[]; pageIndex: number; pageSize: number; total: number }>(SCOPES[kind].path, new URLSearchParams({
      query_keyword: query.trim(), query_kkyx: "", query_kcfl: "", query_kcbq: "", query_xqdm: "", query_skyydm: "",
      query_sfct: "", query_sfym: "0", fixedAutoSubmitBug: "", pageIndex: String(page), pageSize: String(pageSize), sortField: "", sortOrder: "",
    }));
    return {
      kind, page: v.pageIndex, pageSize: v.pageSize, total: v.total,
      items: v.datas.map((r) => ({ ...course(r), enrolled: r.DQRS, capacity: r.KXRS, remaining: r.KXRS - r.DQRS, conflict: r.IS_CONFLICT === 1 })),
    };
  }

  async listSelected() {
    return (await this.req<{ results: CourseRow[] }>(SELECTED_PATH, { method: "GET" })).results.map(course);
  }

  async select(classIdInput: string, kind: CourseSelectionKind) {
    const classId = classIdInput.trim();
    if (!classId) throw new Error("classId 不能为空");
    const submit = await this.post<{ code: number; msg?: string | null }>("sys/xsxkapp/xsxkCourse/choiceCourse.do",
      new URLSearchParams({ bjdm: classId, lx: SCOPES[kind].lx, csrfToken: await this.sessionToken() }));
    if (submit.code === 0) throw new Error(submit.msg || "选课失败");
    const txId = submit.msg?.trim();
    if (!txId) throw new Error("选课响应没有事务 ID");
    const res = await this.waitForResult(txId);
    if (res.code !== 1) throw new Error(res.msg || "选课失败");
    const selected = (await this.listSelected()).find((i) => i.classId === classId);
    if (!selected) throw new Error("选课结果未出现在已选课程中");
    return selected;
  }

  async withdraw(classIdInput: string) {
    const classId = classIdInput.trim();
    if (!classId) throw new Error("classId 不能为空");
    const selected = (await this.listSelected()).find((i) => i.classId === classId);
    if (!selected) throw new Error("该教学班不在当前已选课程中，未提交退课");
    const res = await this.post<{ code: number; msg?: string | null }>("sys/xsxkapp/xsxkCourse/cancelCourse.do",
      new URLSearchParams({ bjdm: classId, csrfToken: await this.sessionToken() }));
    if (res.code !== 1) throw new Error(res.msg || "退课失败");
    if ((await this.listSelected()).some((i) => i.classId === classId)) {
      throw new Error("退课后该教学班仍在已选课程中，请运行 njucli ehall selected 确认结果");
    }
    return selected;
  }

  private async sessionToken(): Promise<string> {
    const s = await this.req<{ loginUserId?: string | number | null; csrfToken?: string | null; msg?: string | null }>(SESSION_PATH, { method: "GET" });
    if (!idStr(s.loginUserId)) throw new Error("研究生选课会话无效，请运行 njucli auth login selection");
    if (!s.csrfToken?.trim()) throw new Error(s.msg || "当前选课时段未提供提交令牌");
    return s.csrfToken.trim();
  }

  private async waitForResult(txId: string): Promise<{ code: number; msg?: string | null }> {
    for (let i = 0; i < 30; i += 1) {
      const env = await this.post<{ msg?: string | null }>("sys/xsxkapp/xsxkCourse/loadXkjgRes.do",
        new URLSearchParams({ xid: txId, sfhqdqxkqqs: i === 0 ? "1" : "0" }));
      if (env.msg?.trim()) return JSON.parse(env.msg) as { code: number; msg?: string | null };
      await delay(1_000);
    }
    throw new Error("选课结果仍在排队，请运行 njucli ehall selected 确认结果");
  }

  private post = <T>(path: string, form: URLSearchParams) => this.req<T>(path, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded; charset=UTF-8", "x-requested-with": "XMLHttpRequest" }, body: form.toString(),
  });

  private async req<T>(path: string, init: RequestInit): Promise<T> {
    const res = await this.fetch(new URL(path, BASE), init);
    if (!res.ok) throw new Error(`研究生选课服务返回 HTTP ${res.status}`);
    const body = await res.text();
    if (isLoginPage(body)) throw new Error("研究生选课会话无效，请运行 njucli auth login selection");
    return JSON.parse(body) as T;
  }
}

const course = (r: CourseRow) => ({
  classId: r.BJDM, courseCode: r.KCDM, name: r.KCMC, className: r.BJMC,
  teachers: r.RKJS.split(/[,，、]/).map((v) => v.trim()).filter(Boolean),
  department: r.KCKKDWMC, campus: r.XQMC, language: r.SKYYMC, credits: r.XF, schedule: r.PKSJDDMS,
});
const idStr = (v: string | number | null | undefined) => (v == null ? "" : String(v).trim());
const isLoginPage = (body: string) => body.includes("studentLoginBtn") || body.includes("未登录不能选课");
