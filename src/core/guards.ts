import { readFile } from "node:fs/promises";
import type { z } from "zod";
import { AppError } from "./errors.js";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function requiredText(value: string, name: string): string {
  const text = value.trim();
  if (!text) throw new AppError("INVALID_INPUT", `${name} 不能为空`);
  return text;
}

export function parseInput<T>(schema: z.ZodType<T>, value: unknown, fallback = "输入参数无效"): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message)).join("；");
    throw new AppError("INVALID_INPUT", details || fallback);
  }
  return parsed.data;
}

export async function readJsonInput<T>(path: string, schema: z.ZodType<T>, label: string): Promise<T> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new AppError("INVALID_INPUT", `${label}不是有效 JSON`);
  }
  return parseInput(schema, value, `${label}格式无效`);
}

export function pickEnum<const T extends readonly string[]>(value: string, allowed: T, label: string): T[number] {
  if ((allowed as readonly string[]).includes(value)) return value as T[number];
  throw new AppError("INVALID_INPUT", `不支持的${label}：${value}`, { hint: `使用 ${allowed.join("、")}` });
}

export function cleanHtml(value: string): string {
  return value.replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/\s+/g, " ").trim();
}

export function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function optStr(value: unknown): string | undefined {
  const text = str(value);
  return text || undefined;
}

export function optNum(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const num = Number(value);
    if (Number.isFinite(num)) return num;
  }
  return undefined;
}

export function asRows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

export type Defined<T extends Record<string, unknown>> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K];
} & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined>;
};

export function defined<T extends Record<string, unknown>>(obj: T): Defined<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out as Defined<T>;
}
