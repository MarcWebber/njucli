import { z } from "zod";
import { AppError } from "../../../src/core/errors.js";
import type { FetchLike } from "../../../src/core/types.js";
import { emapPage, emapQuery, postEHallForm, readEHallAttachments, readEHallStudentId, required as emapRequired, rowSchema, text, type Row } from "./emap.js";

export const HONOR_LINK = "https://ehall.nju.edu.cn/appShow?appId=6100758033855593";
const ROOT = "https://ehallapp.nju.edu.cn/xxfw/sys/yjsrychappnju";
const REFERER = `${ROOT}/*default/index.do`;

export class HonorClient {
  private studentId = "";
  constructor(private readonly fetch: FetchLike) {}

  private async prepare() { if (!this.studentId) this.studentId = await readEHallStudentId(this.fetch, HONOR_LINK, "荣誉称号"); }
  private page = (action: "xsdcxgrrychjxxx" | "xsdcxysqrychxx", params: Record<string, string>, page: number, pageSize: number) =>
    emapPage(this.fetch, `${ROOT}/modules/apply/${action}.do`, REFERER, action, params, page, pageSize, "荣誉称号");

  async honors(page = 1, pageSize = 20) {
    await this.prepare();
    const d = await this.page("xsdcxgrrychjxxx", { XSBH: this.studentId, TJ1: "3", TJ2: "3", TJ3: "3", FHTJ: "" }, page, pageSize);
    return {
      total: d.totalSize, page, pageSize, link: HONOR_LINK,
      items: d.rows.map((r) => ({
        honorId: req(r, "RYCHDM"), name: req(r, "RYCHMC"), category: text(r, "RYCHLXDM_DISPLAY"), level: text(r, "JLJB_DISPLAY"),
        academicYear: text(r, "PDXN_DISPLAY"), term: text(r, "PDXQ_DISPLAY"), opensAt: text(r, "SQKSRQ"), closesAt: text(r, "SQJSRQ"),
        quota: text(r, "FPSL"), eligibility: text(r, "FHTJ"), description: text(r, "JJ"),
      })),
    };
  }

  async honorApplications(page = 1, pageSize = 20) {
    await this.prepare();
    const d = await this.page("xsdcxysqrychxx", { XSBH: this.studentId, XSBH1: this.studentId }, page, pageSize);
    return { total: d.totalSize, page, pageSize, items: d.rows.map(mapApplication), link: HONOR_LINK };
  }

  async honorApplication(applicationId: string) {
    await this.prepare();
    const entries: Row[] = [];
    for (let page = 1; ; page++) {
      const d = await this.page("xsdcxysqrychxx", { XSBH: this.studentId, XSBH1: this.studentId }, page, 100);
      entries.push(...d.rows);
      if (entries.length >= d.totalSize || !d.rows.length) break;
    }
    const entry = entries.find((r) => text(r, "WID") === applicationId);
    if (!entry) throw new AppError("NOT_FOUND", "当前账号的荣誉称号申请中未找到该编号");
    const row = (await emapQuery(this.fetch, ROOT, REFERER, "T_RYCH_GRPDXX", "DATAMODEL", { WID: applicationId }, "荣誉称号"))[0];
    if (!row || text(row, "WID") !== applicationId || text(row, "XSBH") !== this.studentId) throw new AppError("REMOTE_SCHEMA_CHANGED", "荣誉称号记录与当前账号不一致");
    const mapped = mapApplication(entry);
    const rawWf = await postEHallForm(this.fetch, `${ROOT}/modules/apply/gjrychcxxygshzt.do`, REFERER, { RYCHDM: mapped.honorId }, "荣誉称号");
    const wfParsed = z.object({ code: z.literal("0"), datas: z.object({ gjrychcxxygshzt: z.object({ rows: z.array(rowSchema) }) }) }).safeParse(rawWf);
    const attachments = await readEHallAttachments(this.fetch, text(row, "FJ"), "荣誉称号");
    return {
      ...mapped, reason: text(row, "SQLY"), practice: text(row, "BZ5"), awardsSummary: text(row, "DZ_SHRYBG"),
      role: text(row, "DZ_SRZW"), phone: text(row, "DZ_SJH"), email: text(row, "DZ_DZYX"),
      reviewComment: text(row, "SHYJ"), updatedAt: text(row, "CZRQ"),
      workflow: buildWorkflowChain(wfParsed.success ? wfParsed.data.datas.gjrychcxxygshzt.rows : []), attachments, link: HONOR_LINK,
    };
  }
}

const req = (row: Row, key: string) => emapRequired(row, key, "荣誉称号");
const mapApplication = (r: Row) => ({
  applicationId: req(r, "WID"), honorId: req(r, "RYCHDM"), name: req(r, "RYCHMC"), category: text(r, "RYCHLXDM_DISPLAY"),
  department: text(r, "DWDM_DISPLAY"), academicYear: text(r, "PDXN_DISPLAY"), term: text(r, "PDXQ_DISPLAY"),
  statusCode: req(r, "SHZT"), status: req(r, "SHZT_DISPLAY"), appliedAt: text(r, "SQSJ"), returnReason: text(r, "THYY"),
});
function buildWorkflowChain(rows: Row[]): string[] {
  if (!rows.length) return [];
  const nextByCur = new Map<string, string>(), all = new Set<string>();
  for (const r of rows) {
    const cur = text(r, "DQZTDM"), next = text(r, "XBZTDM");
    if (cur && next && !nextByCur.has(cur)) nextByCur.set(cur, next);
    if (cur) all.add(cur);
    if (next) all.add(next);
  }
  const chain: string[] = [], seen = new Set<string>();
  for (let cur = all.has("0") ? "0" : text(rows[0]!, "DQZTDM"); cur && !seen.has(cur); cur = nextByCur.get(cur) ?? "") { seen.add(cur); chain.push(cur); }
  return chain.length === all.size ? chain : [...all].sort((a, b) => Number(a) - Number(b));
}
