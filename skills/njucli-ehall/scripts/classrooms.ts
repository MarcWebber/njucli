import { z } from "zod";
import { AppError } from "../../../src/core/errors.js";
import type { FetchLike } from "../../../src/core/types.js";
import { ehallFetch, ehallJson } from "./emap.js";

const ROOT = "https://ehallapp.nju.edu.cn/jwapp/sys/kxjas";
const APP = "https://ehall.nju.edu.cn/appShow?appId=4768402106681759";
const id = z.string().trim().min(1);
export const classroomQuerySchema = z.object({
  campus: id.describe("校区代码，取自 ehall_classroom_campuses"),
  date: z.string().default("today").describe("today、tomorrow 或 YYYY-MM-DD"),
  period: z.string().regex(/^[1-9]\d*(?:-[1-9]\d*)?$/, "节次使用正整数，例如 5 或 5-8")
    .refine((v) => { const [s = 0, e = s] = v.split("-").map(Number); return Number.isSafeInteger(s) && Number.isSafeInteger(e) && e >= s; },
      "节次须为有效整数，结束节次须大于等于开始节次")
    .describe("单节或连续节次，如 5 或 5-8；整个区间均须空闲"),
  building: id.optional().describe("教学楼代码，取自 ehall_classroom_buildings"),
});
const count = z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/).transform(Number)]);
const roomSchema = z.object({
  JASMC: z.string(), XXXQDM_DISPLAY: z.string().nullish(), JXLDM: z.string().nullish(), JXLDM_DISPLAY: z.string().nullish(),
  JASLXDM_DISPLAY: z.string().nullish(), KXSJ: z.string().nullish(), SKZWS: count.nullish(), KSZWS: count.nullish(),
});

export class ClassroomClient {
  constructor(private readonly fetch: FetchLike) {}

  async classroomCampuses() {
    return (await this.query("/zd/getXxxqdqx.do", "code", {}, z.object({ rows: z.array(z.object({ id, name: z.string() })) }))).rows;
  }

  async classroomBuildings(campus: string) {
    const data = await this.query("/modules/kxjas/jxlcx.do", "jxlcx", { XXXQDM: campus }, z.object({ rows: z.array(z.object({ JXLDM: id, JXLMC: z.string() })) }));
    return data.rows.map((r) => ({ id: r.JXLDM, name: r.JXLMC }));
  }

  async classrooms(input: z.infer<typeof classroomQuerySchema>) {
    const [start, end = start] = input.period.split("-");
    const data = await this.query("/modules/kxjscx/cxkxjs.do", "cxkxjs", {
      KXRQ: input.date, XXXQDM: input.campus, KSJC: start!, JSJC: end!,
      ...(input.building === undefined ? {} : { JXLDM: input.building }), querySetting: "[]",
    }, z.object({ totalSize: count, rows: z.array(roomSchema) }));
    // 上游会把楼栋 111 同时匹配到 11，按返回的楼栋代码精确筛选。
    const rows = input.building === undefined ? data.rows : data.rows.filter((r) => r.JXLDM === input.building);
    return {
      ...input, total: input.building === undefined ? data.totalSize : rows.length,
      items: rows.map((r) => ({
        name: r.JASMC, campus: r.XXXQDM_DISPLAY ?? null, buildingId: r.JXLDM ?? null, building: r.JXLDM_DISPLAY ?? null,
        type: r.JASLXDM_DISPLAY ?? null, time: r.KXSJ ?? null, seats: r.SKZWS ?? null, examSeats: r.KSZWS ?? null,
      })),
    };
  }

  private async query<T>(path: string, key: string, params: Record<string, string>, schema: z.ZodType<T>): Promise<T> {
    await ehallFetch(this.fetch, APP, undefined, "空闲教室");
    const value = await ehallJson<unknown>(this.fetch, ROOT + path, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest", Referer: `${ROOT}/*default/index.do` },
      body: new URLSearchParams(params).toString(),
    }, "空闲教室");
    const env = z.object({ code: z.union([z.string(), z.number()]), datas: z.record(z.string(), z.unknown()).optional() }).safeParse(value);
    if (!env.success) throw new AppError("REMOTE_SCHEMA_CHANGED", "空闲教室响应格式变化");
    if (String(env.data.code) !== "0") throw new AppError("REMOTE_UNAVAILABLE", `空闲教室查询失败，业务码 ${env.data.code}`);
    const parsed = schema.safeParse(env.data.datas?.[key]);
    if (!parsed.success) throw new AppError("REMOTE_SCHEMA_CHANGED", "空闲教室结果字段变化");
    return parsed.data;
  }
}
