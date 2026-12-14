import { z } from "zod";
import { AppError } from "../../../src/core/errors.js";
import type { FetchLike } from "../../../src/core/types.js";
import { emapPage, emapQuery, postEHallForm, readEHallAttachmentFiles, readEHallAttachments, readEHallStudentId, required as emapRequired, rowSchema, text, uploadEHallAttachments, type Row } from "./emap.js";

export const SCHOLARSHIP_LINK = "https://ehall.nju.edu.cn/appShow?appId=5907343959144076";
const ROOT = "https://ehallapp.nju.edu.cn/xxfw/sys/yjsjxjappnju", REFERER = `${ROOT}/*default/index.do`, id = z.string().trim().min(1);
export const scholarshipDraftSchema = z.object({
  applicationId: id.optional(), awardId: id.optional(), levelId: id.optional(), category: z.enum(["1", "2", "3", "4", "5", "6"]).optional(),
  reason: z.string().max(1000).optional(), practice: z.string().max(100).optional(), research: z.string().max(1000).optional(),
  phone: z.string().max(40).optional(), contactPhone: z.string().max(300).optional(), email: z.string().email().max(100).optional(),
  attachments: z.array(id).min(1).max(3).optional(),
}).strict().superRefine((v, ctx) => {
  if (v.applicationId ? Boolean(v.awardId || v.levelId || v.category) : !(v.awardId && v.levelId && v.category)) {
    ctx.addIssue({ code: "custom", message: "修改草稿仅指定 applicationId；新建须指定 awardId、levelId 和 category" });
  }
  if (![v.reason, v.practice, v.research, v.phone, v.contactPhone, v.email, v.attachments].some((x) => x !== undefined)) {
    ctx.addIssue({ code: "custom", message: "至少填写一个内容字段" });
  }
});
export const scholarshipSubmitSchema = z.object({ applicationId: id, confirmed: z.boolean().default(false) });
export type ScholarshipDraftInput = z.infer<typeof scholarshipDraftSchema>;
const EDIT_FIELDS = { reason: "SQLY", practice: "BZ5", research: "DZ_KYCX", phone: "BZ18", contactPhone: "BZ19", email: "DZ_DZYX" } as const;
// These are the fields collected by the official save handler, not an arbitrary model update.
const PRESERVED_FIELDS = ["WID", "XSBH", "PCDM", "PDXN", "PDXQ", "JXJDM", "JXJDJDM", "SQDJ", "JE", "DZ_KHJG", "DZ_SFQYSQBSZ", "SQLY", "BZ5", "DZ_KYCX", "BZ18", "BZ19", "DZ_DZYX", "FJ", "HJJL", "DZ_HYDSSHFJCL", ...Array.from({ length: 30 }, (_, i) => `DZ_SQBZ${i + 1}`)];

export class ScholarshipClient {
  private studentId = "";
  constructor(private readonly fetch: FetchLike) {}
  private async prepare() { if (!this.studentId) this.studentId = await readEHallStudentId(this.fetch, SCHOLARSHIP_LINK, "奖学金"); }
  private post = (path: string, params: Record<string, string>) => postEHallForm(this.fetch, ROOT + path, REFERER, params, "奖学金", true);
  private page = (action: "cxxsysqjxjjl" | "xsdcxjzxx2", params: Record<string, string>, page: number, pageSize: number) =>
    emapPage(this.fetch, `${ROOT}/modules/apply/${action}.do`, REFERER, action, params, page, pageSize, "奖学金").then((d) => ({ ...d, page, pageSize }));
  private query = (action: string, kind: "MINE" | "DATAMODEL", params: Row) => emapQuery(this.fetch, ROOT, REFERER, action, kind, params, "奖学金");

  async scholarships(page = 1, pageSize = 20) {
    await this.prepare();
    const d = await this.page("xsdcxjzxx2", { XSBH: this.studentId, XSBH1: this.studentId, XSBH2: this.studentId, XSBH3: this.studentId, TJ1: "3", TJ2: "3", TJ3: "3", FHTJ: "" }, page, pageSize);
    return { total: d.totalSize, page, pageSize, items: d.rows.map((r) => ({
      awardId: text(r, "JXJDM"), batchId: text(r, "PCDM"), name: text(r, "JXJMC"), academicYear: text(r, "PDXN_DISPLAY"),
      term: text(r, "PDXQ_DISPLAY"), opensAt: text(r, "SQKSSJ"), closesAt: text(r, "SQJSSJ"), eligibility: text(r, "FHTJ"), description: text(r, "JJ"),
    })) };
  }

  async scholarship(awardId: string) {
    await this.prepare();
    const award = (await this.query("T_JXJ_ZL", "DATAMODEL", { JXJDM: awardId }))[0];
    if (!award) throw new AppError("NOT_FOUND", "未找到奖种");
    const levels = await this.query("cxjxjdj", "MINE", { JXJDM: awardId });
    return {
      awardId, name: text(award, "JXJMC"), description: text(award, "JJ"), formMode: text(award, "DZ_SFQYSQBSZ"), groupAward: text(award, "SFTT") === "1",
      levels: levels.map((r) => ({ levelId: text(r, "JXJDJDM"), name: text(r, "DJMC"), amount: text(r, "JE") })), link: SCHOLARSHIP_LINK,
    };
  }

  async scholarshipForm(awardId: string, category: string) {
    const award = await this.scholarship(awardId);
    const batches = await this.query("cxpcdydjxlxxx2", "MINE", { FLDM: category, JXJDM: awardId });
    return {
      award, category, batches: batches.map((r) => ({ batchId: text(r, "PCDM"), year: text(r, "PDXN_DISPLAY"), term: text(r, "PDXQ_DISPLAY") })),
      fields: { reason: { maxLength: award.formMode === "1" ? 600 : 1000 }, practice: { maxLength: 100 }, research: { maxLength: 1000 }, phone: {}, contactPhone: {}, email: {}, attachments: { maxFiles: 3, maxBytesPerFile: 5242880 } },
      template: { awardId, levelId: award.levels.length === 1 ? award.levels[0]!.levelId : "", category, reason: "", practice: "" },
    };
  }

  async scholarshipApplications(page = 1, pageSize = 20) {
    await this.prepare();
    const d = await this.page("cxxsysqjxjjl", { XSBH: this.studentId }, page, pageSize);
    return { total: d.totalSize, page, pageSize, items: d.rows.map(application) };
  }

  private async allApplications(): Promise<Row[]> {
    const rows: Row[] = [];
    for (let page = 1; ; page++) {
      const d = await this.page("cxxsysqjxjjl", { XSBH: this.studentId }, page, 100);
      rows.push(...d.rows);
      if (rows.length >= d.totalSize) return rows;
      if (!d.rows.length) throw new AppError("REMOTE_SCHEMA_CHANGED", "奖学金分页未返回完整记录");
    }
  }

  private async ownRecord(applicationId: string) {
    const entry = (await this.allApplications()).find((r) => text(r, "WID") === applicationId);
    if (!entry) throw new AppError("NOT_FOUND", "当前账号的奖学金申请中未找到该编号");
    const row = (await this.query("T_JXJ_PDXX", "DATAMODEL", { WID: applicationId }))[0];
    if (!row || text(row, "WID") !== applicationId || text(row, "XSBH") !== this.studentId) throw new AppError("REMOTE_SCHEMA_CHANGED", "奖学金记录与当前账号不一致");
    return { entry, row };
  }

  async scholarshipApplication(applicationId: string) {
    await this.prepare();
    const { entry, row } = await this.ownRecord(applicationId);
    return { ...application(entry), editable: text(entry, "SHZT") === "0" && text(row, "SHZT") === "0", values: values(row),
      attachments: await readEHallAttachments(this.fetch, text(row, "FJ"), "奖学金"), link: SCHOLARSHIP_LINK };
  }

  async submitScholarship(applicationId: string, confirmed = false) {
    await this.prepare();
    const { entry, row } = await this.ownRecord(applicationId), canSubmit = text(entry, "SHZT") === "0" && text(row, "SHZT") === "0";
    const preview = { application: application(entry), level: text(entry, "DJMC"), amount: text(row, "JE"),
      values: values(row), attachments: await readEHallAttachments(this.fetch, text(row, "FJ"), "奖学金"), canSubmit };
    if (!confirmed) return { submitted: false, preview, reviewUrl: SCHOLARSHIP_LINK,
      nextStep: canSubmit ? "请向用户展示申请内容和核对链接，询问是否提交；收到明确同意后执行 submit --yes。" : "请查看当前申请的审核状态。" };
    if (!canSubmit) throw new AppError("INVALID_INPUT", `提交对象须为本人草稿（SHZT=0）；当前状态：${req(entry, "SHZT_DISPLAY")}`);
    if ((await this.scholarship(req(row, "JXJDM"))).groupAward) throw new AppError("INVALID_INPUT", "团体奖学金请通过官网核对成员后提交");
    const data = Object.fromEntries(PRESERVED_FIELDS.filter((k) => row[k] !== undefined).map((k) => [k, row[k]]));
    data.JXJSQLXCS = req(entry, "FLDM");
    for (const k of ["PCDM", "PDXN", "PDXQ", "JXJDJDM", "SQLY"]) req(data, k);
    if (!["0", "1"].includes(text(data, "DZ_SFQYSQBSZ"))) throw new AppError("REMOTE_SCHEMA_CHANGED", "请通过官网核对当前申请表单模式");
    const cur = await this.ownRecord(applicationId);
    if (text(cur.entry, "SHZT") !== "0" || text(cur.row, "SHZT") !== "0" || PRESERVED_FIELDS.some((k) => text(cur.row, k) !== text(row, k))) {
      throw new AppError("INVALID_INPUT", "申请内容或状态已变化，请重新预览并取得用户确认");
    }
    const res = await this.post("/modules/scholarShipApply/Applyjxj.do", { data: JSON.stringify({ INDATA: JSON.stringify(data), MODE: "T_JXJ_PDXX", ACTIONTYPE: "MODIFY", TYPE: "1" }) });
    if (res.returnCode !== "#E000000000000" || !res.data || String((res.data as Row).flag) !== "1") {
      throw new AppError("REMOTE_UNAVAILABLE", "提交结果待确认，请先查询申请状态，再决定后续操作");
    }
    const after = await this.ownRecord(applicationId);
    if (text(after.entry, "SHZT") === "0" || req(after.row, "SHZT") !== text(after.entry, "SHZT") || PRESERVED_FIELDS.some((k) => data[k] !== undefined && text(after.row, k) !== text(data, k))) {
      throw new AppError("REMOTE_SCHEMA_CHANGED", "提交响应已成功，申请状态或内容回读待核对，请通过官网确认");
    }
    return { submitted: true, application: application(after.entry), reviewUrl: SCHOLARSHIP_LINK };
  }

  async withdrawScholarship(applicationId: string, confirmed = false) {
    await this.prepare();
    const { entry } = await this.ownRecord(applicationId);
    const info = await postEHallForm(this.fetch, `${ROOT}/modules/scholarShipApply/getScholarShipInfo.do`, REFERER, {
      requestParamStr: JSON.stringify({ WID: applicationId }),
    }, "奖学金");
    const canWithdraw = Boolean((info.data as Row | undefined)?.hasback) && text(entry, "SHZT") !== "0";
    if (!confirmed) {
      return {
        withdrawn: false as const, application: application(entry), canWithdraw, reviewUrl: SCHOLARSHIP_LINK,
        nextStep: canWithdraw ? "请向用户确认是否撤回该奖学金申请；收到明确同意后执行 scholarship withdraw --yes。" : "当前申请状态暂不支持撤回，请核对审核节点。",
      };
    }
    if (!canWithdraw) throw new AppError("INVALID_INPUT", `当前申请不可撤回；状态：${req(entry, "SHZT_DISPLAY")}`);
    const res = await this.post("/modules/scholarShipApply/backScholarShipApply.do", { requestParamStr: JSON.stringify({ WID: applicationId }) });
    if (res.returnCode !== "#E000000000000" || !res.data || String((res.data as Row).FLAG) !== "1") {
      throw new AppError("USER_ACTION_REQUIRED", String((res.data as Row | undefined)?.MSG ?? "撤回未成功，请先查询申请状态"));
    }
    const after = await this.ownRecord(applicationId);
    return { withdrawn: true as const, application: application(after.entry), reviewUrl: SCHOLARSHIP_LINK };
  }

  async deleteScholarship(applicationId: string, confirmed = false) {
    await this.prepare();
    const { entry, row } = await this.ownRecord(applicationId);
    const canDelete = text(entry, "SHZT") === "0" && text(row, "SHZT") === "0";
    if (!confirmed) {
      return {
        deleted: false as const, application: application(entry), canDelete, reviewUrl: SCHOLARSHIP_LINK,
        nextStep: canDelete ? "删除草稿后不可恢复；请向用户确认后执行 scholarship delete --yes。" : "仅支持删除草稿（SHZT=0）；已提交申请请先撤回或通过官网核对。",
      };
    }
    if (!canDelete) throw new AppError("INVALID_INPUT", `只允许删除本人草稿（SHZT=0）；当前状态：${req(entry, "SHZT_DISPLAY")}`);
    const res = await this.post("/modules/scholarShipApply/deleteScholarShipApplyFunc.do", { requestParamStr: JSON.stringify({ WID: applicationId }) });
    if (res.returnCode !== "#E000000000000") throw new AppError("REMOTE_UNAVAILABLE", "删除未确认成功，请先查询申请列表");
    if ((await this.allApplications()).some((r) => text(r, "WID") === applicationId)) {
      throw new AppError("REMOTE_SCHEMA_CHANGED", "删除请求已返回，但记录仍存在，请先查询列表确认");
    }
    return { deleted: true as const, applicationId, reviewUrl: SCHOLARSHIP_LINK };
  }

  async saveScholarshipDraft(input: ScholarshipDraftInput, dryRun = false) {
    const files = await readEHallAttachmentFiles(input.attachments);
    await this.prepare();
    let data: Row, before: Row | undefined;
    if (input.applicationId) {
      const owned = await this.ownRecord(input.applicationId);
      if (text(owned.entry, "SHZT") !== "0" || text(owned.row, "SHZT") !== "0") throw new AppError("INVALID_INPUT", "只允许修改草稿（SHZT=0）；当前申请已进入审核或其他状态");
      before = owned.row;
      data = Object.fromEntries(PRESERVED_FIELDS.filter((k) => before![k] !== undefined).map((k) => [k, before![k]]));
      data.JXJSQLXCS = req(owned.entry, "FLDM");
    } else {
      const available = await this.query("cxpcdydjxlxxx2", "MINE", { FLDM: input.category, JXJDM: input.awardId });
      if (available.length !== 1) throw new AppError("INVALID_INPUT", "所选分类中未找到唯一开放批次，请从官网核对奖种与分类");
      const batch = available[0]!;
      if (text(batch, "JXJDM") !== input.awardId) throw new AppError("REMOTE_SCHEMA_CHANGED", "奖种与批次不匹配");
      const award = await this.scholarship(input.awardId!);
      if (award.groupAward) throw new AppError("INVALID_INPUT", "团体奖学金需在官网维护团队成员");
      const level = award.levels.find((l) => l.levelId === input.levelId);
      if (!level) throw new AppError("INVALID_INPUT", "奖学金等级不属于所选奖种");
      if ((await this.allApplications()).some((r) => text(r, "JXJDM") === input.awardId && text(r, "PDXN") === text(batch, "PDXN"))) {
        throw new AppError("INVALID_INPUT", "本学年已有该奖种申请，请查询并使用现有草稿编号");
      }
      const elig = await this.post("/modules/scholarShipApply/studentCanApply.do", { requestParamStr: JSON.stringify({ XSBH: this.studentId, PCDM: req(batch, "PCDM"), JXJDM: input.awardId!, JXJDJDM: input.levelId! }) });
      if (elig.returnCode !== "#E000000000000" || !elig.data || (elig.data as Row).FLAG !== 1) throw new AppError("INVALID_INPUT", "官网未确认当前账号满足该奖种的申请条件");
      const parsed = z.object({ code: z.literal("0"), datas: z.object({ wysqjbxxbd: z.object({ rows: z.array(rowSchema).min(1) }) }) })
        .safeParse(await this.post("/modules/apply/wysqjbxxbd.do", { XSBH: this.studentId }));
      if (!parsed.success) throw new AppError("REMOTE_SCHEMA_CHANGED", "未能读取当前账号的申请联系方式");
      const contact = parsed.data.datas.wysqjbxxbd.rows[0]!;
      data = { BZ18: text(contact, "SJH"), BZ19: text(contact, "LXDH"), DZ_DZYX: text(contact, "DZXX"), XSBH: this.studentId,
        PCDM: req(batch, "PCDM"), PDXN: req(batch, "PDXN"), PDXQ: req(batch, "PDXQ"), JXJDM: input.awardId, JXJDJDM: level.levelId,
        SQDJ: level.levelId, JE: level.amount, DZ_SFQYSQBSZ: award.formMode, JXJSQLXCS: input.category };
    }
    for (const [k, remote] of Object.entries(EDIT_FIELDS)) { const v = input[k as keyof typeof EDIT_FIELDS]; if (v !== undefined) data[remote] = v; }
    if (!["0", "1"].includes(text(data, "DZ_SFQYSQBSZ"))) throw new AppError("REMOTE_SCHEMA_CHANGED", "未知的奖学金表单模式");
    if (text(data, "DZ_SFQYSQBSZ") === "1" && input.reason && input.reason.length > 600) throw new AppError("INVALID_INPUT", "该奖种动态表单申请理由最多 600 字");
    if (files.length && text(data, "FJ")) throw new AppError("INVALID_INPUT", "草稿已有附件；请在官网维护附件，避免替换或删除已有材料");
    const preview = { applicationId: input.applicationId ?? null, awardId: text(data, "JXJDM"), levelId: text(data, "JXJDJDM"), batchId: text(data, "PCDM"),
      values: values(data), preservesAttachments: Boolean(text(data, "FJ")), attachments: files.map((f) => ({ name: f.name, size: f.bytes.length })) };
    if (dryRun) return { saved: false, preview };
    if (!input.applicationId) {
      const gen = (await this.query("zdscwid", "MINE", {}))[0];
      if (!gen) throw new AppError("REMOTE_SCHEMA_CHANGED", "未取得新草稿编号");
      data.WID = req(gen, "WID");
    }
    if (files.length) {
      const token = await uploadEHallAttachments(this.fetch, files, { fieldName: "bhFile", auth: text(data, "DZ_SFQYSQBSZ") === "1" ? { appName: "jxjapp", beanName: "jxjFileOpAuthManager" } : undefined });
      const uploaded = await readEHallAttachments(this.fetch, token, "奖学金");
      if (JSON.stringify(uploaded.map((f) => [f.name, Number(f.size)]).sort()) !== JSON.stringify(files.map((f) => [f.name, f.bytes.length]).sort())) {
        throw new AppError("REMOTE_SCHEMA_CHANGED", "上传文件回读不一致，尚未绑定草稿；不会自动重试");
      }
      data.FJ = token;
    }
    if (input.applicationId) {
      const cur = await this.ownRecord(input.applicationId);
      if (text(cur.entry, "SHZT") !== "0" || text(cur.row, "SHZT") !== "0" || PRESERVED_FIELDS.some((k) => (cur.row[k] ?? null) !== (before![k] ?? null))) {
        throw new AppError("INVALID_INPUT", "草稿内容或状态已变化，请重新读取后再保存");
      }
    }
    // The shared endpoint also submits applications with TYPE=1. Never accept TYPE or raw INDATA from callers.
    const res = await this.post("/modules/scholarShipApply/Applyjxj.do", { data: JSON.stringify({ INDATA: JSON.stringify(data), MODE: "T_JXJ_PDXX", ACTIONTYPE: input.applicationId ? "MODIFY" : "ADD", TYPE: "0" }) });
    if (res.returnCode !== "#E000000000000" || !res.data || String((res.data as Row).flag) !== "1") throw new AppError("REMOTE_UNAVAILABLE", "草稿保存未确认成功，请先查询申请；不会自动重试");
    const applicationId = req(data, "WID"), after = await this.ownRecord(applicationId);
    if (text(after.entry, "SHZT") !== "0" || text(after.row, "SHZT") !== "0" || PRESERVED_FIELDS.some((k) => data[k] !== undefined && text(after.row, k) !== text(data, k))) {
      throw new AppError("REMOTE_SCHEMA_CHANGED", "保存已返回成功，但草稿状态、内容或附件回读不一致，请到官网核对；不会自动重试");
    }
    return { saved: true, application: application(after.entry), values: values(after.row), reviewUrl: SCHOLARSHIP_LINK, nextStep: "请向用户展示草稿内容和核对链接，询问是否提交；收到明确同意后执行 scholarship submit。" };
  }
}
const req = (row: Row, key: string) => emapRequired(row, key, "奖学金");
const values = (row: Row) => Object.fromEntries(Object.entries(EDIT_FIELDS).map(([k, remote]) => [k, text(row, remote)]));
const application = (r: Row) => ({
  applicationId: req(r, "WID"), awardId: text(r, "JXJDM"), levelId: text(r, "JXJDJDM"), name: text(r, "JXJMC"),
  academicYear: text(r, "PDXN_DISPLAY"), term: text(r, "PDXQ_DISPLAY"), statusCode: req(r, "SHZT"), status: req(r, "SHZT_DISPLAY"),
  appliedAt: text(r, "SQRQ"), returnReason: text(r, "THYY"),
});
