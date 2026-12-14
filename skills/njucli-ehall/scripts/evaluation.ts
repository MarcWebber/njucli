import { z } from "zod";
import { AppError } from "../../../src/core/errors.js";
import { cleanHtml } from "../../../src/core/guards.js";
import type { FetchLike } from "../../../src/core/types.js";
import { emapPage, postEHallForm, readEHallStudentId, required as emapRequired, rowSchema, text, type Row } from "./emap.js";

export const EVALUATION_LINK = "https://ehall.nju.edu.cn/appShow?appId=5051510818951157";
const ROOT = "https://ehallapp.nju.edu.cn/gsapp/sys/wspjapp", REFERER = `${ROOT}/*default/index.do`;

export const evaluationWriteSchema = z.object({
  classId: z.string().trim().min(1), teacherId: z.string().trim().min(1), batchId: z.string().trim().min(1).optional(),
  preset: z.enum(["highest", "second-highest"]).optional(), comment: z.string().max(2000).optional(),
  bestCourseCode: z.string().trim().min(1).optional(), worstCourseCode: z.string().trim().min(1).optional(),
  answers: z.record(z.string().min(1), z.object({
    score: z.union([z.number(), z.string()]).optional(), text: z.string().optional(), reason: z.string().optional(), courseCode: z.string().optional(),
  }).strict()).optional(),
}).strict();
export type EvaluationWriteInput = z.infer<typeof evaluationWriteSchema>;
export interface EvaluationFormInput { questionnaireId: string; termId: string; classId?: string; batchId?: string; teacherId?: string }

export class EvaluationClient {
  private prepared = false;
  constructor(private readonly fetch: FetchLike) {}
  private async prepare() { if (!this.prepared) { await readEHallStudentId(this.fetch, EVALUATION_LINK, "网上评教"); this.prepared = true; } }
  private post = (path: string, params: Record<string, string>, writeNotice = false) => postEHallForm(this.fetch, ROOT + path, REFERER, params, "网上评教", writeNotice);
  private page = (path: string, action: "xskcpjwjcx" | "xskcpjjgcx", params: Record<string, string>, page: number, pageSize: number) =>
    emapPage(this.fetch, ROOT + path, REFERER, action, params, page, pageSize, "网上评教");

  async evaluations() {
    await this.prepare();
    const d = await this.page("/modules/wspj/xskcpjwjcx.do", "xskcpjwjcx", {}, 1, 100);
    return { total: d.totalSize, items: d.rows.map(mapPending), link: EVALUATION_LINK };
  }

  async evaluationHistory(termId?: string, page = 1, pageSize = 20) {
    await this.prepare();
    const d = await this.page("/modules/ckwdpjjl/xskcpjjgcx.do", "xskcpjjgcx", termId ? { querySetting: JSON.stringify([{ name: "XNXQDM", value: termId }]) } : {}, page, pageSize);
    return {
      total: d.totalSize, page, pageSize, link: EVALUATION_LINK,
      items: d.rows.map((r) => ({
        id: req(r, "WID"), batchId: text(r, "PCWID"), batchName: text(r, "PCMC"), termId: text(r, "XNXQDM"), term: text(r, "XNXQDM_DISPLAY"),
        questionnaireId: text(r, "WJWID"), classId: text(r, "BJDM"), className: text(r, "BJMC"), courseCode: text(r, "KCDM"), courseName: text(r, "KCMC"),
        teacherId: text(r, "BPRID"), teacherName: text(r, "BPRXM"), score: r.ZF == null || r.ZF === "" ? null : Number(r.ZF),
        statusCode: Number(r.ZTDM), status: text(r, "ZTDM_DISPLAY"), submittedAt: text(r, "TJSJ"),
      })),
    };
  }

  private async loadRawForm(input: EvaluationFormInput) {
    const wj = z.object({
      wjList: z.array(rowSchema), wjnrList: z.array(rowSchema),
      wjnrxxList: z.array(rowSchema).default([]), wjxxzxxList: z.array(rowSchema).default([]), xkjgList: z.array(rowSchema).default([]),
    }).safeParse(await this.post("/wspj/loadWjxx.do", { WJWID: input.questionnaireId, XNXQDM: input.termId }));
    if (!wj.success || !wj.data.wjList[0]) throw new AppError("REMOTE_SCHEMA_CHANGED", "评教问卷结构响应变化");
    let details: Row[] = [];
    if (input.classId && input.batchId && input.teacherId) {
      const mx = z.object({ pjjgmxList: z.array(rowSchema) }).safeParse(await this.post("/wspj/loadPjjgmxxx.do", {
        BJDM: input.classId, PCWID: input.batchId, WJWID: input.questionnaireId, BPRID: input.teacherId,
      }));
      if (!mx.success) throw new AppError("REMOTE_SCHEMA_CHANGED", "评教明细响应变化");
      details = mx.data.pjjgmxList;
    }
    return { ...wj.data, details };
  }

  async evaluationForm(input: EvaluationFormInput) {
    await this.prepare();
    return buildForm(input.questionnaireId, input.termId, await this.loadRawForm(input));
  }

  private async resolveTargetAndAnswers(input: EvaluationWriteInput, requireComplete: boolean) {
    const rows = (await this.page("/modules/wspj/xskcpjwjcx.do", "xskcpjwjcx", {}, 1, 100)).rows
      .filter((r) => text(r, "BJDM") === input.classId && text(r, "RKJSZGH") === input.teacherId && (!input.batchId || text(r, "PCWID") === input.batchId));
    if (!rows.length) throw new AppError("NOT_FOUND", "当前开放评教列表中未找到该课程与教师");
    if (rows.length > 1) throw new AppError("INVALID_INPUT", "匹配到多个评教批次，请指定 batchId");
    const row = rows[0]!;
    if (Number(row.SFWCPJ) === 1) throw new AppError("INVALID_INPUT", "该课程已完成评教，不能重复修改");

    const target = mapPending(row);
    const form = buildForm(target.questionnaireId, target.termId, await this.loadRawForm(target));
    const payloadAnswers: Row[] = [], previewAnswers: Array<{ id: string; prompt: string; type: string; value: unknown; reason?: string }> = [];
    let totalScore = 0, bestCourseValue = "", worstCourseValue = "", hasBest = false, hasWorst = false;

    for (const q of form.questions) {
      const ov = input.answers?.[q.id], obj: Row = { WJNRWID: q.id, SFHZDF: q.countedInScore ? 1 : 0 };
      let valStr = "", previewVal: unknown = null, reason: string | undefined;
      if (q.typeCode === 1) {
        let scoreVal: string | number | undefined = ov?.score;
        if (scoreVal === undefined && input.preset && q.options.length) {
          const distinct = [...new Set([...q.options].sort((a, b) => b.score - a.score).map((o) => o.score))];
          scoreVal = input.preset === "second-highest" && distinct.length > 1 ? distinct[1] : distinct[0];
        }
        if (scoreVal === undefined && q.currentAnswer?.score != null) scoreVal = q.currentAnswer.score;
        valStr = scoreVal === undefined ? "" : String(scoreVal).trim();
        if (valStr && q.options.length) {
          const num = Number(valStr), matched = q.options.find((o) => Number.isFinite(num) && o.score === num);
          if (!matched) throw new AppError("INVALID_INPUT", `题目「${q.prompt}」分值 ${valStr} 不在可选选项中（可选：${q.options.map((o) => `${o.score}:${o.label}`).join("、")}）`);
          valStr = String(matched.score);
          reason = ov?.reason ?? q.currentAnswer?.reason ?? undefined;
          if (matched.requiresReason && !reason) throw new AppError("INVALID_INPUT", `题目「${q.prompt}」选择 ${matched.label} 须填写理由`);
        }
        obj.DF = valStr; if (reason) obj.PJYY = reason; previewVal = valStr === "" ? null : Number(valStr);
      } else if (q.typeCode === 3) {
        valStr = ov?.text ?? input.comment ?? q.currentAnswer?.text ?? "";
        if (q.maxLength && valStr.length > q.maxLength) throw new AppError("INVALID_INPUT", `题目「${q.prompt}」回答超过最大长度 ${q.maxLength}`);
        obj.TXNR = valStr; previewVal = valStr;
      } else if (q.typeCode === 4 || q.typeCode === 5) {
        valStr = ov?.courseCode ?? (q.typeCode === 4 ? input.bestCourseCode : input.worstCourseCode) ?? q.currentAnswer?.courseCode ?? "";
        obj.BY5 = valStr; previewVal = valStr;
        if (q.typeCode === 4) { hasBest = true; bestCourseValue = valStr; } else { hasWorst = true; worstCourseValue = valStr; }
      }
      if (q.countedInScore && valStr !== "" && Number.isFinite(Number(valStr))) totalScore += Number(valStr);
      if (requireComplete && q.required && q.typeCode !== 0 && valStr === "") throw new AppError("INVALID_INPUT", `必答题「${q.prompt}」尚未填写`);
      payloadAnswers.push(obj);
      if (q.typeCode !== 0) previewAnswers.push({ id: q.id, prompt: q.prompt, type: q.type, value: previewVal, ...(reason ? { reason } : {}) });
    }
    if (requireComplete && hasBest && !bestCourseValue) throw new AppError("INVALID_INPUT", "请选择体验最好课程");
    if (requireComplete && hasWorst && !worstCourseValue) throw new AppError("INVALID_INPUT", "请选择体验最差课程");
    if (hasBest && hasWorst && bestCourseValue && bestCourseValue === worstCourseValue) throw new AppError("INVALID_INPUT", "体验最好与体验最差课程不能相同");
    return { row, target, totalScore, payloadAnswers, previewAnswers };
  }

  private async writeEvaluation(targetRow: Row, ztdm: "0" | "99", payloadAnswers: Row[]) {
    const res = await this.post("/modules/wspj/pjjgxg.do", {
      XNXQDM: text(targetRow, "XNXQDM"), BJDM: text(targetRow, "BJDM"), PCWID: text(targetRow, "PCWID"), WJWID: text(targetRow, "WJWID"),
      BPRID: text(targetRow, "RKJSZGH"), BPRXM: text(targetRow, "RKJSXM"), KCDM: text(targetRow, "KCDM"), KCMC: text(targetRow, "KCMC"),
      BJMC: text(targetRow, "BJMC"), KKDW: text(targetRow, "KKDW"), ZTDM: ztdm, ZF: "0", PJJGMXJSON: JSON.stringify(payloadAnswers),
    }, true);
    const p = (res.datas as Row | undefined)?.pjjgxg as Row | undefined;
    if (p?.code !== 1) throw new AppError("REMOTE_UNAVAILABLE", `评教保存未确认成功${p && text(p, "msg") ? `：${text(p, "msg")}` : ""}；请先查询评教列表，勿直接重试`);
  }

  async saveEvaluation(input: EvaluationWriteInput, dryRun = false) {
    await this.prepare();
    const { row, target, totalScore, payloadAnswers, previewAnswers } = await this.resolveTargetAndAnswers(input, false);
    if (dryRun) return { saved: false, mode: "draft" as const, target, totalScore, answers: previewAnswers, reviewUrl: EVALUATION_LINK };
    await this.writeEvaluation(row, "0", payloadAnswers);
    const verify = await this.post("/wspj/loadPjjgmxxx.do", { BJDM: target.classId, PCWID: target.batchId, WJWID: target.questionnaireId, BPRID: target.teacherId });
    const savedList = Array.isArray(verify.pjjgmxList) ? verify.pjjgmxList : [];
    if (!savedList.length) throw new AppError("REMOTE_SCHEMA_CHANGED", "暂存响应已成功，但未回读到已保存的评教明细，请到官网核对");
    return { saved: true, mode: "draft" as const, target, totalScore, savedCount: savedList.length, reviewUrl: EVALUATION_LINK, nextStep: "草稿已暂存并回读，确认后可执行 eval submit --yes 提交。" };
  }

  async submitEvaluation(input: EvaluationWriteInput, confirmed = false) {
    await this.prepare();
    const { row, target, totalScore, payloadAnswers, previewAnswers } = await this.resolveTargetAndAnswers(input, true);
    if (!confirmed) return { submitted: false, preview: { target, totalScore, answers: previewAnswers }, reviewUrl: EVALUATION_LINK, nextStep: "请向用户展示评教结果预览与总分，收到明确同意后加 --yes 或设置 confirmed=true 提交。" };
    await this.writeEvaluation(row, "99", payloadAnswers);
    const afterRow = (await this.page("/modules/wspj/xskcpjwjcx.do", "xskcpjwjcx", {}, 1, 100)).rows
      .find((r) => text(r, "BJDM") === target.classId && text(r, "RKJSZGH") === target.teacherId && text(r, "PCWID") === target.batchId);
    if (!afterRow || Number(afterRow.SFWCPJ) !== 1) throw new AppError("REMOTE_SCHEMA_CHANGED", "提交已返回成功，但回读仍未标记为已评教，请到官网确认");
    return { submitted: true, target: mapPending(afterRow), totalScore, reviewUrl: EVALUATION_LINK };
  }
}

const req = (row: Row, key: string) => emapRequired(row, key, "网上评教");
const mapPending = (r: Row) => ({
  batchId: text(r, "PCWID"), batchName: text(r, "PCMC"), termId: text(r, "XNXQDM"), term: text(r, "XNXQDM_DISPLAY"),
  opensAt: text(r, "PJKSRQ"), closesAt: text(r, "PJJSRQ"), questionnaireId: text(r, "WJWID"), questionnaireName: text(r, "WJMC"),
  classId: text(r, "BJDM"), className: text(r, "BJMC"), courseCode: text(r, "KCDM"), courseName: text(r, "KCMC"),
  teacherId: text(r, "RKJSZGH"), teacherName: text(r, "RKJSXM"), departmentCode: text(r, "KKDW"), department: text(r, "KKDW_DISPLAY"),
  completed: Number(r.SFWCPJ) === 1,
});
function buildForm(questionnaireId: string, termId: string, raw: { wjList: Row[]; wjnrList: Row[]; wjnrxxList: Row[]; wjxxzxxList: Row[]; xkjgList: Row[]; details: Row[] }) {
  const detailByWid = new Map(raw.details.map((d) => [text(d, "WJNRWID"), d]));
  const typeMap: Record<number, string> = { 0: "section", 3: "text", 4: "best-course", 5: "worst-course" };
  return {
    questionnaireId, termId, title: text(raw.wjList[0]!, "MC"), description: cleanHtml(text(raw.wjList[0]!, "WJSM")), link: EVALUATION_LINK,
    questions: [...raw.wjnrList].sort((a, b) => Number(a.PX ?? 0) - Number(b.PX ?? 0)).map((q) => {
      const wid = req(q, "WID"), tc = Number(q.LX), customOpts = raw.wjnrxxList.filter((o) => text(o, "WJNRWID") === wid);
      const groupOpts = customOpts.length ? customOpts : raw.wjxxzxxList.filter((o) => text(o, "XXZWID") === text(q, "XXZWID"));
      const saved = detailByWid.get(wid);
      return {
        id: wid, order: Number(q.PX ?? 0), typeCode: tc, type: tc === 1 ? (Number(q.GJSZ) === 2 ? "star" : "choice") : (typeMap[tc] ?? "other"),
        prompt: text(q, "NR"), required: Number(q.SFBD) === 1, countedInScore: Number(q.SFCYHZDF) === 1,
        maxLength: q.TXNRCD == null ? null : Number(q.TXNRCD),
        options: tc === 1 ? [...groupOpts].sort((a, b) => Number(a.PX ?? 0) - Number(b.PX ?? 0)).map((o) => ({
          id: text(o, "WID"), label: text(o, "XXMC"), score: Number(o.DYFZ), requiresReason: text(o, "SFTXYY") === "1",
        })) : [],
        currentAnswer: saved ? {
          score: saved.DF == null || saved.DF === "" ? null : Number(saved.DF), text: text(saved, "TXNR") || null,
          courseCode: text(saved, "BY5") || null, reason: text(saved, "PJYY") || null,
        } : null,
      };
    }),
    courseChoices: raw.xkjgList.map((c) => ({ courseCode: text(c, "KCDM"), courseName: text(c, "KCMC"), classId: text(c, "BJDM") })),
  };
}
