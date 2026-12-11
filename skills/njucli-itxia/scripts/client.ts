import { z } from "zod";
import { AppError, asAppError } from "../../../src/core/errors.js";

const ORIGIN = "https://itxia.nju.edu.cn";
export const ITXIA_ORDER_URL = `${ORIGIN}/custom/order`, ITXIA_RETRIEVE_URL = `${ORIGIN}/custom/retrieve`;
export const orderIdSchema = z.string().trim().min(1);
export const identityInputSchema = z.object({ name: z.string().trim().min(1), phone: z.string().trim().min(1) });
export const orderInputSchema = z.strictObject({
  name: identityInputSchema.shape.name,
  phone: z.string().trim().regex(/^1(3\d|4[5-9]|5[0-35-9]|6[567]|7[0-8]|8\d|9[0-35-9])\d{8}$/, "请填写官网支持的手机号"),
  email: z.email(), campus: z.enum(["XIANLIN", "GULOU", "SUZHOU"]),
  brandModel: z.string().trim().min(1), os: z.string().trim().min(1), freeTime: z.string().trim().min(1), description: z.string().trim().min(1),
  qq: z.string().trim().regex(/^[1-9][0-9]{4,10}$/).nullable().default(null), warranty: z.string().trim().min(1).nullable().default(null), acceptEmailNotification: z.boolean().default(true),
});
// 官网预约单页 /custom/order 仅从 localStorage.requestedOrderId（JSON 字符串）读取编号，路由与查询参数均不携带编号。
export const orderLinks = (id: string) => ({
  url: ITXIA_ORDER_URL, retrieveUrl: ITXIA_RETRIEVE_URL,
  openScript: `localStorage.setItem("requestedOrderId", ${JSON.stringify(JSON.stringify(id))}); location.href = "/custom/order";`,
});

const STATUS = { PENDING: "待接单", HANDLING: "处理中", DONE: "已完成", CANCELED: "已取消" } as const;
const CAMPUS = { XIANLIN: "仙林", GULOU: "鼓楼", SUZHOU: "苏州" } as const;
const person = z.object({ realName: z.string() }), attachment = z.object({ _id: z.string(), fileName: z.string(), mimeType: z.string(), size: z.number() });
const order = z.object({
  _id: z.string().min(1), status: z.enum(["PENDING", "HANDLING", "DONE", "CANCELED"]), name: z.string(), phone: z.string(),
  email: z.string().nullish(), campus: z.enum(["XIANLIN", "GULOU", "SUZHOU"]), brandModel: z.string(), os: z.string(),
  description: z.string(), freeTime: z.string().nullish(), createTime: z.string(), handler: person.nullish(), attachments: z.array(attachment),
  reply: z.array(z.object({ content: z.string(), createTime: z.string(), postBy: person.nullish(), attachments: z.array(attachment) })),
});

export class ItxiaClient {
  async create(input: z.output<typeof orderInputSchema>) {
    const created = parse(z.object({ _id: z.string().min(1) }), await this.req("/custom/order", { ...input, agreement: true, attachments: [] }));
    try {
      const data = await this.status(created._id);
      for (const k of ["name", "phone", "email", "campus", "brandModel", "os", "description", "freeTime"] as const) {
        if (data[k] !== input[k]) throw new AppError("REMOTE_SCHEMA_CHANGED", `预约单回读字段 ${k} 与提交内容存在差异`);
      }
      return data;
    } catch (err) {
      const cause = asAppError(err);
      throw new AppError(cause.code, "预约已提交，详情回读待确认", { hint: `请先执行 njucli itxia status ${created._id} 核对本单，再决定后续操作。`, details: { orderId: created._id, reason: cause.message }, cause });
    }
  }

  async status(id: string) {
    const d = parse(order, await this.req(`/custom/order/${encodeURIComponent(id)}`));
    if (d._id !== id) throw new AppError("REMOTE_SCHEMA_CHANGED", "预约详情编号与查询目标存在差异");
    return {
      id: d._id, ...orderLinks(d._id), status: d.status, statusText: STATUS[d.status], name: d.name, phone: d.phone,
      email: d.email ?? null, campus: d.campus, campusName: CAMPUS[d.campus], brandModel: d.brandModel, os: d.os,
      description: d.description, freeTime: d.freeTime ?? null, createTime: d.createTime, handler: d.handler?.realName ?? null,
      attachments: d.attachments, replies: d.reply.map((r) => ({ author: r.postBy?.realName ?? d.name, createTime: r.createTime, content: r.content, attachments: r.attachments })),
    };
  }

  async cancel(id: string) {
    await this.req(`/custom/order/${encodeURIComponent(id)}/cancel`, undefined, "PUT");
    const d = await this.status(id);
    if (d.status !== "CANCELED") throw new AppError("REMOTE_UNAVAILABLE", `预约单 ${id} 未能取消，当前状态为 ${d.status}`, { details: { orderId: id, status: d.status } });
    return d;
  }

  async retrieve(identity: { name: string; phone: string }) {
    const d = await this.status(parse(z.string().min(1), await this.req("/custom/order/retrieve", identity)));
    if (d.name !== identity.name || d.phone !== identity.phone) throw new AppError("REMOTE_SCHEMA_CHANGED", "找回的预约单与提供的姓名、手机号存在差异");
    return d;
  }

  private async req(path: string, body?: unknown, method?: "PUT"): Promise<unknown> {
    const res = await fetch(`${ORIGIN}/api${path}`, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: { "content-type": "application/json", "itxia-from": ORIGIN },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) throw new AppError("REMOTE_UNAVAILABLE", `IT 侠服务返回 HTTP ${res.status}`);
    const r = parse(z.object({ code: z.number(), message: z.string().optional(), payload: z.unknown() }), await res.json());
    if (r.code !== 0) throw new AppError(r.code === 8 ? "NOT_FOUND" : "REMOTE_UNAVAILABLE", r.message ?? `IT 侠服务返回业务码 ${r.code}`);
    return r.payload;
  }
}

export type ItxiaOrder = Awaited<ReturnType<ItxiaClient["status"]>>;
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new AppError("REMOTE_SCHEMA_CHANGED", "IT 侠响应格式有变，请核对官网预约单");
  return r.data;
}
