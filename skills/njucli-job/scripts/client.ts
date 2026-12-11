import { AppError } from "../../../src/core/errors.js";
import { asRows, cleanHtml, isRecord, optNum, optStr } from "../../../src/core/guards.js";
import type { FetchLike } from "../../../src/core/types.js";

const API = "https://job.nju.edu.cn/api/career", WEB = "https://job.nju.edu.cn/career";
type Row = Record<string, unknown>;
export interface JobListOptions { query?: string; page?: number; size?: number }
export interface JobPositionOptions extends JobListOptions { location?: string; education?: string; fullTime?: boolean }

export class JobClient {
  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  private async getJson<T>(path: string, params?: Record<string, string | number | undefined>): Promise<T> {
    const url = new URL(API + path);
    if (params) for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    const res = await this.fetchImpl(url.toString());
    let parsed: unknown;
    try { parsed = JSON.parse(await res.text()); } catch { throw new AppError("REMOTE_SCHEMA_CHANGED", `就业网返回非 JSON 响应（HTTP ${res.status}）`); }
    if (!res.ok) {
      const msg = optStr((parsed as Row | null)?.message);
      if (res.status === 401 || res.status === 403) throw new AppError("AUTH_REQUIRED", msg ?? `就业网需要校内登录权限（HTTP ${res.status}）`);
      if (res.status === 404) throw new AppError("NOT_FOUND", msg ?? "未找到对应的就业信息记录");
      throw new AppError("REMOTE_UNAVAILABLE", msg ?? `就业网请求失败（HTTP ${res.status}）`);
    }
    return parsed as T;
  }

  async positions(o: JobPositionOptions = {}) {
    const page = o.page ?? 1, size = o.size ?? 20;
    const raw = await this.getJson<{ content: Row[]; page: Row }>("/job/positions", {
      page, size, keywords: o.query?.trim(), location: o.location?.trim(), education: o.education?.trim(),
      fullTime: o.fullTime === undefined ? undefined : String(o.fullTime),
    });
    return {
      ...pageMeta(raw.page, page, size),
      items: (raw.content ?? []).map((e) => {
        const rec = asRow(e.recruitment), co = asRow(rec.company), rid = str(rec.id);
        return {
          recruitmentId: rid, companyId: str(co.id), company: str(co.name), theme: str(rec.theme), deadline: str(rec.deadline),
          unavailable: Boolean(e.unavailable),
          positions: asRows(rec.positions).map((p) => {
            const pos = asRow(p.position), reg = asRow(p.region);
            return {
              id: str(p.id), name: str(pos.name), education: str(pos.education), fullTime: typeof pos.fullTime === "boolean" ? pos.fullTime : null,
              count: num(p.count), salary: str(p.salary), salaryType: str(asRow(p.salaryType).value),
              region: [str(reg.province), str(reg.city), str(reg.district)].filter(Boolean).join("/") || null, updatedAt: str(p.updatedAt),
            };
          }),
          url: rid ? `${WEB}/jobs-v2?recruitmentId=${encodeURIComponent(rid)}` : WEB,
        };
      }),
    };
  }

  async recruitments(o: JobListOptions = {}) {
    const page = o.page ?? 1, size = o.size ?? 20;
    const raw = await this.getJson<{ content: Row[]; page: Row }>("/job/recruitments", { page, size, keywords: o.query?.trim() });
    return { ...pageMeta(raw.page, page, size), items: (raw.content ?? []).map(mapRecruitment) };
  }

  async recruitment(id: string) {
    const r = await this.getJson<Row>(`/job/recruitments/${encodeURIComponent(id)}`);
    return {
      ...mapRecruitment(r), email: str(r.email), website: str(r.website), intro: clean(r.intro), companyIntro: clean(asRow(r.company).intro),
      positions: asRows(r.positions).map((p) => {
        const pos = asRow(p.position), reg = asRow(p.region);
        return {
          id: str(p.id), name: str(pos.name), education: str(pos.education), fullTime: typeof pos.fullTime === "boolean" ? pos.fullTime : null,
          count: num(p.count), salary: str(p.salary),
          region: [str(reg.province), str(reg.city), str(reg.district)].filter(Boolean).join("/") || null,
          description: clean(p.description ?? pos.description), updatedAt: str(p.updatedAt),
        };
      }),
    };
  }

  async talks(o: JobListOptions = {}) {
    const page = o.page ?? 1, size = o.size ?? 20;
    const raw = await this.getJson<{ content: Row[]; page: Row }>("/job/fair/specifics", { page, size, keywords: o.query?.trim() });
    return { ...pageMeta(raw.page, page, size), items: (raw.content ?? []).map(mapTalk) };
  }

  async talk(id: string) {
    const r = await this.getJson<Row>(`/job/fair/specifics/${encodeURIComponent(id)}`);
    return { ...mapTalk(r), intro: clean(r.intro), seatRange: str(r.seatRange),
      groupCompanies: asRows(r.groupCompanies).map((g) => str(g.name) || str(asRow(g.company).name)).filter(Boolean) };
  }

  async fairs(o: JobListOptions = {}) {
    const page = o.page ?? 1, size = o.size ?? 20;
    const raw = await this.getJson<{ content: Row[]; page: Row }>("/job/fair/mutual-selections", { page, size, keywords: o.query?.trim() });
    return {
      ...pageMeta(raw.page, page, size),
      items: (raw.content ?? []).map((r) => {
        const id = str(r.id);
        return { id, title: str(r.title) || str(r.theme) || str(r.name), campus: str(asRow(r.campus).value),
          venue: str(asRow(r.venue).name), startAt: str(r.startAt), endAt: str(r.endAt), url: id ? `${WEB}/fairs/${encodeURIComponent(id)}` : WEB };
      }),
    };
  }

  async notices(o: JobListOptions = {}) {
    const page = o.page ?? 1, size = o.size ?? 20;
    const raw = await this.getJson<{ content: Row[]; page: Row }>("/content/informations", { page, size, keywords: o.query?.trim() });
    return {
      ...pageMeta(raw.page, page, size),
      items: (raw.content ?? []).map((r) => ({
        id: str(r.id), title: str(r.title), type: str(r.type), publishedAt: str(r.publishedAt),
        loginRequired: Boolean(r.loginRequired), externalLink: str(r.externalLink), url: `${WEB}/informations/${encodeURIComponent(str(r.id) ?? "")}`,
      })),
    };
  }

  async notice(id: string) {
    const r = await this.getJson<Row>(`/content/informations/${encodeURIComponent(id)}`);
    return { id: str(r.id), title: str(r.title), type: str(r.type), publishedAt: str(r.publishedAt),
      externalLink: str(r.externalLink), content: clean(r.content), url: `${WEB}/informations/${encodeURIComponent(id)}` };
  }

  async calendar(year: number, month: number) {
    const raw = await this.getJson<{ dates?: number[]; events?: Row[] }>("/calendar/events", { year, month });
    return { year, month, dates: raw.dates ?? [], events: (raw.events ?? []).map((e) => ({
      id: str(e.sourceId), date: num(e.date), title: str(e.title), type: str(e.eventType) || str(e.type),
      sourceEntity: str(e.sourceEntity), campus: str(e.campus), venue: str(e.venueName), startAt: str(e.startAt), endAt: str(e.endAt),
    })) };
  }
}

const asRow = (v: unknown): Row => (isRecord(v) ? v : {});
const str = (v: unknown) => v == null ? null : (String(v).trim() || null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const clean = (v: unknown) => { const s = str(v); return s ? (cleanHtml(s) || null) : null; };
const pageMeta = (p: Row | undefined, fallbackPage: number, fallbackSize: number) => {
  const r = asRow(p);
  return { total: optNum(r.totalElements) ?? 0, page: optNum(r.number) ?? fallbackPage, size: optNum(r.size) ?? fallbackSize, totalPages: optNum(r.totalPages) ?? 0 };
};
const mapRecruitment = (r: Row) => {
  const id = str(r.id), co = asRow(r.company);
  return { id, companyId: str(co.id), company: str(co.name), theme: str(r.theme), deadline: str(r.deadline),
    applyAt: str(r.applyAt), status: str(r.status), url: id ? `${WEB}/jobs-v2?recruitmentId=${encodeURIComponent(id)}` : WEB };
};
const mapTalk = (r: Row) => {
  const id = str(r.id), co = asRow(r.company), v = asRow(r.venue), c = asRow(r.campus);
  return { id, company: str(co.name), theme: str(r.theme), type: str(r.type), campus: str(c.value), venue: str(v.name),
    capacity: num(v.capacity), startAt: str(r.startAt), endAt: str(r.endAt), timePeriod: str(r.timePeriodLabel) || str(r.timePeriod),
    url: id ? `${WEB}/talks/${encodeURIComponent(id)}` : WEB };
};
