import { AppError } from "../../../src/core/errors.js";
import type { FetchLike } from "../../../src/core/types.js";

const API = {
  app: "https://ehall.nju.edu.cn/appShow?appId=4770397878132218",
  index: "https://ehallapp.nju.edu.cn/jwapp/sys/wdkb/*default/index.do?_roleId=20230211151103310&EMAP_LANG=zh&THEME=",
  role: "https://ehallapp.nju.edu.cn/jwapp/sys/funauthapp/api/changeAppRole/wdkb/20230211151103310.do",
  terms: { url: "https://ehallapp.nju.edu.cn/jwapp/sys/wdkb/modules/jshkcb/xnxqcx.do", key: "xnxqcx" },
  currentTerm: { url: "https://ehallapp.nju.edu.cn/jwapp/sys/wdkb/modules/jshkcb/dqxnxq.do", key: "dqxnxq" },
  termDates: { url: "https://ehallapp.nju.edu.cn/jwapp/sys/wdkb/modules/jshkcb/cxjcs.do", key: "cxjcs" },
  schedule: { url: "https://ehallapp.nju.edu.cn/jwapp/sys/wdkb/modules/xskcb/cxxszhxqkb.do", key: "cxxszhxqkb" },
} as const;

export interface TermRow { DM: string; MC: string }
export interface TermDateRow { XN: string; XQ: string; XQKSRQ: string }
export interface CourseRow { JXBID: string; KCM: string; SKJS?: string | null; JASMC?: string | null; XXXQDM_DISPLAY?: string | null; KSJC: number; JSJC: number; SKXQ: number; SKZC: string }
export interface AcademicTerm { id: string; name: string; startsOn: string | null }
export interface ScheduledCourse {
  teachingClassId: string; name: string; teachers: string[];
  arrangements: Array<{ weekday: number; startPeriod: number; startTime: string; endTime: string; weeks: number[]; location: string | null; campus: string | null }>;
}
export interface CourseSchedule { term: AcademicTerm; courses: ScheduledCourse[] }
export interface CourseOccurrence {
  occurrenceId: string; name: string; teachers: string[]; date: string; startTime: string; endTime: string; location: string | null; campus: string | null;
}

export class EHallTimetableClient {
  private prep: Promise<void> | undefined;
  private term: Promise<TermRow> | undefined;
  constructor(private readonly fetch: FetchLike) {}

  listTerms = async () => (await this.prepare(), this.rows<TermRow>(API.terms, new URLSearchParams({ "*order": "-DM" })));
  listTermDates = async () => (await this.prepare(), this.rows<TermDateRow>(API.termDates));
  currentTerm(): Promise<TermRow> {
    return this.term ??= (async () => {
      await this.prepare();
      const term = (await this.rows<TermRow>(API.currentTerm, new URLSearchParams()))[0];
      if (!term) throw new AppError("NOT_FOUND", "没有查询到当前学期");
      return term;
    })();
  }
  async listSchedule(termId: string): Promise<CourseRow[]> {
    await this.prepare();
    return (await this.rows<CourseRow>(API.schedule, new URLSearchParams({ XNXQDM: termId, pageSize: "999", pageNumber: "1" })))
      .map((r) => ({ ...r, KSJC: Number(r.KSJC), JSJC: Number(r.JSJC), SKXQ: Number(r.SKXQ) }));
  }

  private async prepare() {
    await (this.prep ??= (async () => { await this.req(API.app); await this.req(API.index); await this.req(API.role); })());
  }

  private async rows<T>(ep: { url: string; key: string }, form?: URLSearchParams): Promise<T[]> {
    const res = await this.req(ep.url, form && { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
    const parsed = JSON.parse(await res.text()) as { code: string | number; datas: Record<string, { rows: T[] }> };
    if (String(parsed.code) !== "0") throw new Error(`课表服务返回业务错误 ${parsed.code}`);
    return parsed.datas[ep.key]!.rows;
  }

  private async req(url: string, init?: RequestInit) {
    const res = await this.fetch(url, init);
    if (new URL(res.url).hostname === "authserver.nju.edu.cn" || res.status === 401) {
      throw new AppError("AUTH_REQUIRED", "课表会话未登录或已经失效", { hint: "运行 njucli auth login timetable", authCommand: "njucli auth login timetable" });
    }
    if (res.status === 403) {
      throw new AppError("PERMISSION_DENIED", "当前账号无权访问本科课表，请按学籍选择课表入口", { hint: "研究生课表使用 njucli ehall graduate-schedule；本科生请联系学校确认应用权限" });
    }
    if (!res.ok) throw new Error(`课表服务返回 HTTP ${res.status}`);
    return res;
  }
}
