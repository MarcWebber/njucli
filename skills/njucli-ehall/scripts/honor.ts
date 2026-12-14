import { z } from "zod";
import { AppError } from "../../../src/core/errors.js";
import type { FetchLike } from "../../../src/core/types.js";
import {
  emapPage, emapQuery, postEHallForm, readEHallAttachmentFiles, readEHallAttachments,
  readEHallStudentId, required as emapRequired, rowSchema, text, uploadEHallAttachments, type Row,
} from "./emap.js";

export const HONOR_LINK = "https://ehall.nju.edu.cn/appShow?appId=6100758033855593";
const ROOT = "https://ehallapp.nju.edu.cn/xxfw/sys/yjsrychappnju";
const REFERER = `${ROOT}/*default/index.do`;
const id = z.string().trim().min(1);

export const honorDraftSchema = z.object({
  applicationId: id.optional(),
  honorId: id.optional(),
  reason: z.string().max(1000).optional(),
  practice: z.string().max(100).optional(),
  awardsSummary: z.string().max(1000).optional(),
  role: z.string().max(200).optional(),
  phone: z.string().max(40).optional(),
  contactPhone: z.string().max(300).optional(),
  email: z.string().email().max(100).optional(),
  attachments: z.array(id).min(1).max(3).optional(),
}).strict().superRefine((v, ctx) => {
  if (v.applicationId ? Boolean(v.honorId) : !v.honorId) {
    ctx.addIssue({ code: "custom", message: "修改草稿仅指定 applicationId；新建须指定 honorId" });
  }
  if (![v.reason, v.practice, v.awardsSummary, v.role, v.phone, v.contactPhone, v.email, v.attachments].some((x) => x !== undefined)) {
    ctx.addIssue({ code: "custom", message: "至少填写一个内容字段" });
  }
});
export const honorActionSchema = z.object({ applicationId: id, confirmed: z.boolean().default(false) });
export type HonorDraftInput = z.infer<typeof honorDraftSchema>;

const EDIT_FIELDS = {
  reason: "SQLY", practice: "BZ5", awardsSummary: "DZ_SHRYBG", role: "DZ_SRZW",
  phone: "DZ_SJH", contactPhone: "DZ_LXDH", email: "DZ_DZYX",
} as const;
const PRESERVED_FIELDS = [
  "WID", "XSBH", "RYCHDM", "PDXN", "PDXQ", "DWDM", "DZ_SFQYSQBSZ",
  "SQLY", "BZ5", "DZ_SHRYBG", "DZ_SRZW", "DZ_SJH", "DZ_LXDH", "DZ_DZYX", "DZ_ZZMMDM",
  "FJ", "HJJL", "DZ_HYDSSHFJCL", ...Array.from({ length: 30 }, (_, i) => `DZ_SQBZ${i + 1}`),
];

export class HonorClient {
  private studentId = "";
  constructor(private readonly fetch: FetchLike) {}

  private async prepare() { if (!this.studentId) this.studentId = await readEHallStudentId(this.fetch, HONOR_LINK, "荣誉称号"); }
  private post = (path: string, params: Record<string, string>, writeNotice = false) =>
    postEHallForm(this.fetch, ROOT + path, REFERER, params, "荣誉称号", writeNotice);
  private page = (action: "xsdcxgrrychjxxx" | "xsdcxysqrychxx", params: Record<string, string>, page: number, pageSize: number) =>
    emapPage(this.fetch, `${ROOT}/modules/apply/${action}.do`, REFERER, action, params, page, pageSize, "荣誉称号");
  private query = (action: string, kind: "MINE" | "DATAMODEL", params: Row) => emapQuery(this.fetch, ROOT, REFERER, action, kind, params, "荣誉称号");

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

  async honorForm(honorId: string) {
    await this.prepare();
    const zl = (await this.query("T_RYCH_ZL", "DATAMODEL", { RYCHDM: honorId }))[0];
    if (!zl) throw new AppError("NOT_FOUND", "未找到该荣誉称号");
    if (text(zl, "RYCHLXDM") !== "1") throw new AppError("INVALID_INPUT", "仅支持个人荣誉称号；集体荣誉称号请在官网办理");
    const formMode = text(zl, "DZ_SFQYSQBSZ") || "0";
    const contact = await this.readContactDefaults();
    return {
      honor: {
        honorId, name: text(zl, "RYCHMC"), academicYear: text(zl, "PDXN_DISPLAY"), term: text(zl, "PDXQ_DISPLAY"),
        opensAt: text(zl, "SQKSRQ"), closesAt: text(zl, "SQJSRQ"), open: text(zl, "XSKSQ") === "1", description: text(zl, "JJ"),
      },
      formMode,
      defaults: { phone: text(contact, "SJH"), contactPhone: text(contact, "LXDH"), email: text(contact, "DZXX"), role: text(contact, "BZ11") },
      fields: {
        reason: { maxLength: formMode === "1" ? 600 : 1000 }, practice: { maxLength: 100 }, awardsSummary: { maxLength: 1000 },
        role: { maxLength: 200 }, phone: {}, contactPhone: {}, email: {}, attachments: { maxFiles: 3, maxBytesPerFile: 5242880 },
      },
      template: { honorId, reason: "", practice: "" },
      link: HONOR_LINK,
    };
  }

  async honorApplications(page = 1, pageSize = 20) {
    await this.prepare();
    const d = await this.page("xsdcxysqrychxx", { XSBH: this.studentId, XSBH1: this.studentId }, page, pageSize);
    return { total: d.totalSize, page, pageSize, items: d.rows.map(mapApplication), link: HONOR_LINK };
  }

  private async allApplications(): Promise<Row[]> {
    const rows: Row[] = [];
    for (let page = 1; ; page++) {
      const d = await this.page("xsdcxysqrychxx", { XSBH: this.studentId, XSBH1: this.studentId }, page, 100);
      rows.push(...d.rows);
      if (rows.length >= d.totalSize) return rows;
      if (!d.rows.length) throw new AppError("REMOTE_SCHEMA_CHANGED", "荣誉称号分页未返回完整记录");
    }
  }

  private async ownRecord(applicationId: string) {
    const entry = (await this.allApplications()).find((r) => text(r, "WID") === applicationId);
    if (!entry) throw new AppError("NOT_FOUND", "当前账号的荣誉称号申请中未找到该编号");
    const row = (await this.query("T_RYCH_GRPDXX", "DATAMODEL", { WID: applicationId }))[0];
    if (!row || text(row, "WID") !== applicationId || text(row, "XSBH") !== this.studentId) {
      throw new AppError("REMOTE_SCHEMA_CHANGED", "荣誉称号记录与当前账号不一致");
    }
    return { entry, row };
  }

  private async readContactDefaults(): Promise<Row> {
    const parsed = z.object({ code: z.literal("0"), datas: z.object({ wysqjbxxbd: z.object({ rows: z.array(rowSchema).min(1) }) }) })
      .safeParse(await this.post("/modules/apply/wysqjbxxbd.do", { XSBH: this.studentId }));
    if (!parsed.success) throw new AppError("REMOTE_SCHEMA_CHANGED", "未能读取当前账号的申请联系方式");
    return parsed.data.datas.wysqjbxxbd.rows[0]!;
  }

  async honorApplication(applicationId: string) {
    await this.prepare();
    const { entry, row } = await this.ownRecord(applicationId);
    const mapped = mapApplication(entry);
    const rawWf = await this.post("/modules/apply/gjrychcxxygshzt.do", { RYCHDM: mapped.honorId });
    const wfParsed = z.object({ code: z.literal("0"), datas: z.object({ gjrychcxxygshzt: z.object({ rows: z.array(rowSchema) }) }) }).safeParse(rawWf);
    const attachments = await readEHallAttachments(this.fetch, text(row, "FJ"), "荣誉称号");
    return {
      ...mapped, editable: text(entry, "SHZT") === "0" && text(row, "SHZT") === "0", values: readValues(row),
      reason: text(row, "SQLY"), practice: text(row, "BZ5"), awardsSummary: text(row, "DZ_SHRYBG"),
      role: text(row, "DZ_SRZW"), phone: text(row, "DZ_SJH"), email: text(row, "DZ_DZYX"),
      reviewComment: text(row, "SHYJ"), updatedAt: text(row, "CZRQ"),
      workflow: buildWorkflowChain(wfParsed.success ? wfParsed.data.datas.gjrychcxxygshzt.rows : []), attachments, link: HONOR_LINK,
    };
  }

  async saveHonorDraft(input: HonorDraftInput, dryRun = false) {
    const files = await readEHallAttachmentFiles(input.attachments);
    await this.prepare();
    let data: Row, before: Row | undefined;
    if (input.applicationId) {
      const owned = await this.ownRecord(input.applicationId);
      if (text(owned.entry, "SHZT") !== "0" || text(owned.row, "SHZT") !== "0") {
        throw new AppError("INVALID_INPUT", "只允许修改草稿（SHZT=0）；当前申请已进入审核或其他状态");
      }
      before = owned.row;
      data = Object.fromEntries(PRESERVED_FIELDS.filter((k) => before![k] !== undefined).map((k) => [k, before![k]]));
    } else {
      const zl = (await this.query("T_RYCH_ZL", "DATAMODEL", { RYCHDM: input.honorId! }))[0];
      if (!zl) throw new AppError("NOT_FOUND", "未找到该荣誉称号");
      if (text(zl, "RYCHLXDM") !== "1") throw new AppError("INVALID_INPUT", "集体荣誉称号请在官网维护成员后提交");
      if (text(zl, "XSKSQ") !== "1") throw new AppError("INVALID_INPUT", "当前荣誉称号未开放学生申报");
      if ((await this.allApplications()).some((r) => text(r, "RYCHDM") === input.honorId && text(r, "PDXN") === text(zl, "PDXN") && text(r, "PDXQ") === text(zl, "PDXQ"))) {
        throw new AppError("INVALID_INPUT", "当前学年学期已有该荣誉称号申请，请查询并使用现有申请编号");
      }
      const offerings = await this.page("xsdcxgrrychjxxx", { XSBH: this.studentId, TJ1: "3", TJ2: "3", TJ3: "3", FHTJ: "" }, 1, 100);
      const offering = offerings.rows.find((r) => text(r, "RYCHDM") === input.honorId);
      const dwdm = text(offering ?? zl, "DWDM");
      const elig = await this.post("/modules/studentApply/checkSubmitApply.do", {
        requestParamStr: JSON.stringify({ RYCHDM: input.honorId!, PDXN: req(zl, "PDXN"), PDXQ: req(zl, "PDXQ"), JE: text(zl, "JE"), DWDM: dwdm }),
      });
      const eligData = elig.data as Row | undefined;
      if (elig.returnCode !== "#E000000000000" || !eligData || String(eligData.flag) === "0") {
        throw new AppError("INVALID_INPUT", String(eligData?.message ?? "官网未确认当前账号满足该荣誉称号的申报条件"), { details: eligData });
      }
      const contact = await this.readContactDefaults();
      data = {
        XSBH: this.studentId, RYCHDM: input.honorId, PDXN: req(zl, "PDXN"), PDXQ: req(zl, "PDXQ"), DWDM: dwdm,
        DZ_SFQYSQBSZ: text(zl, "DZ_SFQYSQBSZ") || "0",
        DZ_SJH: text(contact, "SJH"), DZ_LXDH: text(contact, "LXDH"), DZ_DZYX: text(contact, "DZXX"), DZ_SRZW: text(contact, "BZ11"),
      };
    }
    for (const [k, remote] of Object.entries(EDIT_FIELDS)) {
      const v = input[k as keyof typeof EDIT_FIELDS];
      if (v !== undefined) data[remote] = v;
    }
    if (!["0", "1"].includes(text(data, "DZ_SFQYSQBSZ"))) throw new AppError("REMOTE_SCHEMA_CHANGED", "未知的荣誉称号表单模式");
    if (text(data, "DZ_SFQYSQBSZ") === "1" && input.reason && input.reason.length > 600) throw new AppError("INVALID_INPUT", "该荣誉称号动态表单申请理由最多 600 字");
    if (files.length && text(data, "FJ")) throw new AppError("INVALID_INPUT", "草稿已有附件；请在官网维护附件，避免替换或删除已有材料");
    const preview = {
      applicationId: input.applicationId ?? null, honorId: text(data, "RYCHDM"),
      academicYear: text(data, "PDXN"), term: text(data, "PDXQ"),
      values: readValues(data), preservesAttachments: Boolean(text(data, "FJ")),
      attachments: files.map((f) => ({ name: f.name, size: f.bytes.length })),
    };
    if (dryRun) return { saved: false as const, preview, reviewUrl: HONOR_LINK };
    if (!input.applicationId) {
      const gen = (await this.query("zdscwid", "MINE", {}))[0];
      if (!gen) throw new AppError("REMOTE_SCHEMA_CHANGED", "未取得新草稿编号");
      data.WID = req(gen, "WID");
    }
    if (files.length) {
      const token = await uploadEHallAttachments(this.fetch, files, {
        fieldName: "bhFile",
        auth: text(data, "DZ_SFQYSQBSZ") === "1" ? { appName: "rychapp", beanName: "rychFileOpAuthManager" } : undefined,
      });
      const uploaded = await readEHallAttachments(this.fetch, token, "荣誉称号");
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
    const res = await this.post("/modules/studentApply/executeModeInfo.do", {
      data: JSON.stringify({ INDATA: JSON.stringify(data), MODE: "T_RYCH_GRPDXX", ACTIONTYPE: input.applicationId ? "MODIFY" : "ADD", TYPE: "0" }),
    }, true);
    if (res.returnCode !== "#E000000000000" || !res.data || String((res.data as Row).flag) !== "1") {
      throw new AppError("REMOTE_UNAVAILABLE", String((res.data as Row | undefined)?.message ?? "草稿保存未确认成功，请先查询申请；不会自动重试"));
    }
    const applicationId = req(data, "WID"), after = await this.ownRecord(applicationId);
    if (text(after.entry, "SHZT") !== "0" || text(after.row, "SHZT") !== "0" || PRESERVED_FIELDS.some((k) => data[k] !== undefined && text(after.row, k) !== text(data, k))) {
      throw new AppError("REMOTE_SCHEMA_CHANGED", "保存已返回成功，但草稿状态、内容或附件回读不一致，请到官网核对；不会自动重试");
    }
    return { saved: true as const, application: mapApplication(after.entry), values: readValues(after.row), reviewUrl: HONOR_LINK, nextStep: "请向用户展示草稿内容和核对链接，询问是否提交；收到明确同意后执行 honor submit。" };
  }

  async submitHonor(applicationId: string, confirmed = false) {
    await this.prepare();
    const { entry, row } = await this.ownRecord(applicationId), canSubmit = text(entry, "SHZT") === "0" && text(row, "SHZT") === "0";
    const preview = {
      application: mapApplication(entry), values: readValues(row),
      attachments: await readEHallAttachments(this.fetch, text(row, "FJ"), "荣誉称号"), canSubmit,
    };
    if (!confirmed) {
      return {
        submitted: false as const, preview, reviewUrl: HONOR_LINK,
        nextStep: canSubmit ? "请向用户展示申请内容和核对链接，询问是否提交；收到明确同意后执行 honor submit --yes。" : "请查看当前申请的审核状态。",
      };
    }
    if (!canSubmit) throw new AppError("INVALID_INPUT", `提交对象须为本人草稿（SHZT=0）；当前状态：${req(entry, "SHZT_DISPLAY")}`);
    const data = Object.fromEntries(PRESERVED_FIELDS.filter((k) => row[k] !== undefined).map((k) => [k, row[k]]));
    for (const k of ["RYCHDM", "PDXN", "PDXQ", "SQLY"]) req(data, k);
    if (!["0", "1"].includes(text(data, "DZ_SFQYSQBSZ"))) throw new AppError("REMOTE_SCHEMA_CHANGED", "请通过官网核对当前申请表单模式");
    const cur = await this.ownRecord(applicationId);
    if (text(cur.entry, "SHZT") !== "0" || text(cur.row, "SHZT") !== "0" || PRESERVED_FIELDS.some((k) => text(cur.row, k) !== text(row, k))) {
      throw new AppError("INVALID_INPUT", "申请内容或状态已变化，请重新预览并取得用户确认");
    }
    const res = await this.post("/modules/studentApply/executeModeInfo.do", {
      data: JSON.stringify({ INDATA: JSON.stringify(data), MODE: "T_RYCH_GRPDXX", ACTIONTYPE: "MODIFY", TYPE: "1" }),
    }, true);
    if (res.returnCode !== "#E000000000000" || !res.data || String((res.data as Row).flag) !== "1") {
      throw new AppError("REMOTE_UNAVAILABLE", String((res.data as Row | undefined)?.message ?? "提交结果待确认，请先查询申请状态，再决定后续操作"));
    }
    const after = await this.ownRecord(applicationId);
    if (text(after.entry, "SHZT") === "0" || req(after.row, "SHZT") !== text(after.entry, "SHZT") || PRESERVED_FIELDS.some((k) => data[k] !== undefined && text(after.row, k) !== text(data, k))) {
      throw new AppError("REMOTE_SCHEMA_CHANGED", "提交响应已成功，申请状态或内容回读待核对，请通过官网确认");
    }
    return { submitted: true as const, application: mapApplication(after.entry), reviewUrl: HONOR_LINK };
  }

  async withdrawHonor(applicationId: string, confirmed = false) {
    await this.prepare();
    const { entry } = await this.ownRecord(applicationId);
    const info = await this.post("/modules/studentApply/getHonorInfo.do", { requestParamStr: JSON.stringify({ WID: applicationId, RYCH_TYPE: "1" }) });
    const canWithdraw = Boolean((info.data as Row | undefined)?.hasback) && text(entry, "SHZT") !== "0";
    if (!confirmed) {
      return {
        withdrawn: false as const, application: mapApplication(entry), canWithdraw, reviewUrl: HONOR_LINK,
        nextStep: canWithdraw ? "请向用户确认是否撤回该荣誉称号申请；收到明确同意后执行 honor withdraw --yes。" : "当前申请状态暂不支持撤回，请核对审核节点。",
      };
    }
    if (!canWithdraw) throw new AppError("INVALID_INPUT", `当前申请不可撤回；状态：${req(entry, "SHZT_DISPLAY")}`);
    const res = await this.post("/modules/studentApply/backHonorApply.do", { requestParamStr: JSON.stringify({ WID: applicationId, RYCH_TYPE: "1" }) }, true);
    if (res.returnCode !== "#E000000000000" || !res.data || String((res.data as Row).FLAG) !== "1") {
      throw new AppError("USER_ACTION_REQUIRED", String((res.data as Row | undefined)?.MSG ?? "撤回未成功，请先查询申请状态"));
    }
    const after = await this.ownRecord(applicationId);
    return { withdrawn: true as const, application: mapApplication(after.entry), reviewUrl: HONOR_LINK };
  }

  async deleteHonor(applicationId: string, confirmed = false) {
    await this.prepare();
    const { entry, row } = await this.ownRecord(applicationId);
    const canDelete = text(entry, "SHZT") === "0" && text(row, "SHZT") === "0";
    if (!confirmed) {
      return {
        deleted: false as const, application: mapApplication(entry), canDelete, reviewUrl: HONOR_LINK,
        nextStep: canDelete ? "删除草稿后不可恢复；请向用户确认后执行 honor delete --yes。" : "仅支持删除草稿（SHZT=0）；已提交申请请先撤回或通过官网核对。",
      };
    }
    if (!canDelete) throw new AppError("INVALID_INPUT", `只允许删除本人草稿（SHZT=0）；当前状态：${req(entry, "SHZT_DISPLAY")}`);
    const res = await this.post("/modules/studentApply/deleteHonorApply.do", { requestParamStr: JSON.stringify({ WID: applicationId }) }, true);
    if (res.returnCode !== "#E000000000000") throw new AppError("REMOTE_UNAVAILABLE", "删除未确认成功，请先查询申请列表");
    if ((await this.allApplications()).some((r) => text(r, "WID") === applicationId)) {
      throw new AppError("REMOTE_SCHEMA_CHANGED", "删除请求已返回，但记录仍存在，请先查询列表确认");
    }
    return { deleted: true as const, applicationId, reviewUrl: HONOR_LINK };
  }
}

const req = (row: Row, key: string) => emapRequired(row, key, "荣誉称号");
const readValues = (row: Row) => Object.fromEntries(Object.entries(EDIT_FIELDS).map(([k, remote]) => [k, text(row, remote)]));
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
