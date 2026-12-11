import { load } from "cheerio";
import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { AppError } from "../../../src/core/errors.js";
import { saveFile } from "../../../src/core/fs.js";
import type { FetchLike } from "../../../src/core/types.js";

const DIRECTORY_URL = "https://www.nju.edu.cn/xybm.htm", SERVICES_URL = "https://www.nju.edu.cn/xyfw/hqfw.htm";
export type KnowledgeKind = "overview" | "teacher";
export interface KnowledgeSource { url: string; fetchedAt: string; selector?: string; contactSelector?: string }
export interface Institution {
  id: string; name: string; category: string; parentId?: string; url?: string;
  source: KnowledgeSource; contact?: { phone?: string; email?: string; source: KnowledgeSource };
}
export interface KnowledgeRecord {
  id: string; institutionId: string; kind: KnowledgeKind; title: string; text: string; source: KnowledgeSource;
  category?: string; department?: string; role?: string; phone?: string; email?: string; office?: string;
}
interface LogisticsService { unit: string; department: string; phone: string; source: KnowledgeSource }
interface InstitutionSnapshot {
  schemaVersion: 1; generatedAt: string; institutions: Institution[]; records: KnowledgeRecord[];
  services: LogisticsService[]; coverage: Array<{ institutionId: string; notes: string[]; rosterSource?: KnowledgeSource }>;
}
export interface SearchOptions { institution?: string | undefined; kind?: KnowledgeKind | undefined; limit?: number | undefined; offset?: number | undefined }

export class InstitutionClient {
  constructor(
    private readonly fetch: FetchLike = globalThis.fetch,
    private readonly snapshotPath: string | URL = new URL(
      import.meta.url.endsWith("/client.js") ? "../../../../skills/njucli-institution/references/机构资料.json" : "../references/机构资料.json",
      import.meta.url,
    ),
  ) {}

  private async snapshot(): Promise<InstitutionSnapshot> {
    const snap = JSON.parse(await readFile(this.snapshotPath, "utf8")) as InstitutionSnapshot;
    for (const r of snap.records) {
      if (r.kind !== "teacher") continue;
      r.text = researchDirection(r.text);
      if (r.category) r.category = basicCategory(r.category);
    }
    return snap;
  }

  async list(query = "", live = false) {
    const snap = await this.snapshot(), fetchedAt = live ? new Date().toISOString() : snap.generatedAt;
    const items = live ? parseInstitutionDirectory(await this.html(DIRECTORY_URL), fetchedAt, DIRECTORY_URL) : snap.institutions;
    return { mode: live ? "live" : "snapshot", fetchedAt, items: items.filter((i) => matches(query, i.name, i.category, i.id)) };
  }

  async show(id: string, live = false) {
    const snap = await this.snapshot(), institution = findInst(snap, id);
    const recs = snap.records.filter((r) => r.institutionId === institution.id && r.kind !== "teacher");
    const records: KnowledgeRecord[] = [];
    for (const r of recs) records.push(live ? await this.liveRecord(r) : r);
    if (live && !recs.length) throw new AppError("NOT_FOUND", "该机构尚无可实时读取的简介来源，请查看官网入口");
    return { mode: live ? "live" : "snapshot", institution, records,
      teacherCount: snap.records.filter((r) => r.institutionId === institution.id && r.kind === "teacher").length,
      coverage: snap.coverage.find((i) => i.institutionId === institution.id) ?? null, generatedAt: snap.generatedAt };
  }

  teachers = (query = "", opts: Omit<SearchOptions, "kind"> = {}) => this.search(query, { ...opts, kind: "teacher" });

  async teacher(id: string, live = false) {
    const snap = await this.snapshot(), rec = snap.records.find((i) => i.id === id && i.kind === "teacher");
    if (!rec) throw new AppError("NOT_FOUND", "教师 ID 不存在，请从 institution teachers 选择");
    return { mode: live ? "live" : "snapshot", institution: findInst(snap, rec.institutionId), record: live ? await this.liveRecord(rec) : rec,
      rosterSource: snap.coverage.find((i) => i.institutionId === rec.institutionId)?.rosterSource, generatedAt: snap.generatedAt };
  }

  async search(query: string, opts: SearchOptions = {}) {
    const snap = await this.snapshot(), inst = opts.institution === undefined ? undefined : findInst(snap, opts.institution);
    const items = snap.records.filter((r) => (!inst || r.institutionId === inst.id) && (!opts.kind || r.kind === opts.kind)
      && matches(query, r.title, r.text, r.department ?? "", r.role ?? "", r.category ?? "", r.phone ?? "", r.email ?? "", r.office ?? ""));
    if (opts.kind === "teacher") items.sort((a, b) => Number(Boolean(b.phone || b.email)) - Number(Boolean(a.phone || a.email)));
    const offset = opts.offset ?? 0, limit = opts.limit ?? 20;
    return {
      mode: "snapshot", generatedAt: snap.generatedAt, total: items.length, offset, limit,
      items: items.slice(offset, offset + limit).map(({ text, ...r }) => ({
        ...r, excerpt: searchExcerpt(text, query), institutionName: snap.institutions.find((i) => i.id === r.institutionId)?.name ?? r.institutionId,
      })),
    };
  }

  async services(query = "", live = false) {
    const snap = await this.snapshot(), fetchedAt = live ? new Date().toISOString() : snap.generatedAt;
    const items = live ? parseLogisticsServices(await this.html(SERVICES_URL), fetchedAt, SERVICES_URL) : snap.services;
    return { mode: live ? "live" : "snapshot", fetchedAt, items: items.filter((i) => matches(query, i.unit, i.department, i.phone)) };
  }

  async dump(output: string) {
    const snap = await this.snapshot(), directory = resolve(output);
    await mkdir(join(directory, "institutions"), { recursive: true });
    const sections = { institutions: snap.institutions, records: snap.records, services: snap.services, coverage: snap.coverage };
    const snapJson = `{\n  "schemaVersion": ${snap.schemaVersion},\n  "generatedAt": ${JSON.stringify(snap.generatedAt)},\n${Object.entries(sections)
      .map(([n, arr]) => `  "${n}": [\n${arr.map((i) => `    ${JSON.stringify(i)}`).join(",\n")}\n  ]`).join(",\n")}\n}\n`;
    const dirMd = ["# 机构目录", "", `快照时间：${snap.generatedAt}`, "", "| ID | 名称 | 分类 | 官网 |", "| --- | --- | --- | --- |",
      ...snap.institutions.map((i) => `| ${cell(i.id)} | ${cell(i.name)} | ${cell(i.category)} | ${i.url ? `[官网](${i.url})` : "—"} |`), ""].join("\n");
    const files = [await saveFile(join(directory, "机构资料.json"), snapJson), await saveFile(join(directory, "机构目录.md"), dirMd)];
    for (const inst of snap.institutions.filter((i) => snap.records.some((r) => r.institutionId === i.id))) {
      files.push(await saveFile(join(directory, "institutions", `${inst.name.replace(/[\\/:*?"<>|]/g, "-")}.md`), institutionMarkdown(inst, snap)));
    }
    const svcMd = ["# 后勤电话", "", ...(snap.services[0] ? [`来源：${snap.services[0].source.url}`, `采集时间：${snap.services[0].source.fetchedAt}`, ""] : []),
      "| 单位 | 部门 | 办公电话 |", "| --- | --- | --- |", ...snap.services.map((i) => `| ${cell(i.unit)} | ${cell(i.department)} | ${cell(i.phone)} |`), ""].join("\n");
    files.push(await saveFile(join(directory, "后勤电话.md"), svcMd));
    return { directory, generatedAt: snap.generatedAt, files };
  }

  private async liveRecord(record: KnowledgeRecord): Promise<KnowledgeRecord> {
    if (!record.source.selector) throw new AppError("NOT_FOUND", "该记录仅收录公开名录或来源说明，尚无可实时读取的独立正文，请查看来源链接");
    const html = await this.html(record.source.url), body = extractText(html, record.source.selector);
    const basic = record.kind === "teacher" ? basicTeacher(body, record.title) : { text: basicOverview(body) };
    if (record.kind === "teacher" && record.source.contactSelector && "email" in basic) {
      const contactText = extractText(html, record.source.contactSelector), contacts = basicTeacher(contactText, record.title);
      Object.assign(basic, { phone: contacts.phone || basic.phone, email: contacts.email || contactEmail(contactText) || basic.email, office: contacts.office || basic.office });
    }
    const result = { ...record, ...basic, source: { ...record.source, fetchedAt: new Date().toISOString() } };
    if ("role" in basic && !basic.role && record.role) result.role = record.role;
    return result;
  }

  private async html(url: string): Promise<string> {
    const res = await this.fetch(url, { headers: { accept: "text/html,application/xhtml+xml" }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`机构官网返回 HTTP ${res.status}：${url}`);
    if (new URL(res.url).hostname === "authserver.nju.edu.cn") throw new AppError("AUTH_REQUIRED", "该来源已跳转学校登录页，公开查询无法读取正文");
    return decodeHtml(new Uint8Array(await res.arrayBuffer()), res.headers.get("content-type"));
  }
}

export function parseInstitutionDirectory(html: string, fetchedAt: string, url = DIRECTORY_URL): Institution[] {
  const SPECIAL: Record<string, string> = { "经济学院": "nubs-economics", "管理学院": "nubs-management", "化工学院": "chemical-engineering", "先进制造学院": "advanced-manufacturing", "药学院": "pharmacy" };
  const PREFIX: Record<string, string> = { "党群组织": "party", "行政部门": "admin", "基础教学科研单位与高等研究院": "research", "直属单位": "direct" };
  const $ = load(html), source = { url, fetchedAt, selector: ".yxbm" }, items: Institution[] = [];
  for (const group of $(".yxbm > ul").toArray()) {
    const category = $(group).children("h3").text().trim();
    if (!category) throw new AppError("REMOTE_SCHEMA_CHANGED", "机构目录缺少分类标题");
    for (const row of $(group).children("li").toArray()) {
      const primary = $(row).children("h4").children("a").first(), name = primary.text().trim();
      if (!name) throw new AppError("REMOTE_SCHEMA_CHANGED", "机构目录缺少名称");
      const make = (n: string, href: string | undefined, parentId?: string): Institution => {
        if (!n) throw new AppError("REMOTE_SCHEMA_CHANGED", "机构目录缺少子机构名称");
        const target = href?.trim() ? new URL(href.trim(), url) : undefined;
        if (target && !["https:", "http:"].includes(target.protocol)) throw new AppError("REMOTE_SCHEMA_CHANGED", "机构官网链接不是 HTTP 地址");
        const id = SPECIAL[n] ?? (category === "学院" && target ? target.hostname.split(".")[0]! : `${PREFIX[category] ?? category}-${n}`);
        return { id, name: n, category, source, ...(parentId ? { parentId } : {}), ...(target ? { url: target.href } : {}) };
      };
      const inst = make(name, primary.attr("href"));
      items.push(inst);
      for (const child of $(row).children(".bm-er").children("a").toArray()) items.push(make($(child).text().trim(), $(child).attr("href"), inst.id));
    }
  }
  if (!items.length) throw new AppError("REMOTE_SCHEMA_CHANGED", "官方机构目录为空");
  if (new Set(items.map((i) => i.id)).size !== items.length) throw new AppError("REMOTE_SCHEMA_CHANGED", "官方机构目录存在重复标识，请核对机构关系");
  return items;
}

export function parseLogisticsServices(html: string, fetchedAt: string, url = SERVICES_URL): LogisticsService[] {
  const $ = load(html), source = { url, fetchedAt, selector: "#vsb_content_2 table" }, rows = $(source.selector).first().find("tr").toArray(), grid: string[][] = [];
  for (const [rIdx, row] of rows.entries()) {
    const values = grid[rIdx] ??= [];
    let col = 0;
    for (const c of $(row).children("td, th").toArray()) {
      while (values[col] !== undefined) col++;
      const value = $(c).text().replace(/\s+/g, " ").trim(), h = Number($(c).attr("rowspan") ?? 1), w = Number($(c).attr("colspan") ?? 1);
      if (!Number.isSafeInteger(h) || !Number.isSafeInteger(w) || h < 1 || w < 1 || rIdx + h > rows.length || col + w > 3) throw new AppError("REMOTE_SCHEMA_CHANGED", "后勤表格合并单元格结构变化");
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) (grid[rIdx + y] ??= [])[col + x] = value;
      col += w;
    }
  }
  if (grid[0]?.join("|") !== "单位|部门|办公电话") throw new AppError("REMOTE_SCHEMA_CHANGED", "后勤表格表头变化");
  const items: LogisticsService[] = [];
  for (const row of grid.slice(1)) {
    if (row.every((v) => !v)) continue;
    const [unit, department, phone] = row;
    if (row.length !== 3 || !unit || !department || !phone) throw new AppError("REMOTE_SCHEMA_CHANGED", "后勤表格缺少单位、部门或办公电话");
    items.push({ unit, department, phone, source });
  }
  if (!items.length) throw new AppError("REMOTE_SCHEMA_CHANGED", "后勤服务表为空");
  return items;
}

const findInst = (snap: InstitutionSnapshot, id: string) => {
  const i = snap.institutions.find((item) => item.id === id || item.name === id);
  if (!i) throw new AppError("NOT_FOUND", "机构不存在，请从 institution list 选择 ID 或完整名称");
  return i;
};
const matches = (query: string, ...values: string[]) => {
  const t = values.join("\n").toLocaleLowerCase();
  return query.trim().toLocaleLowerCase().split(/\s+/).every((w) => t.includes(w));
};
function searchExcerpt(text: string, query: string): string {
  const w = query.trim().toLocaleLowerCase().split(/\s+/)[0] ?? "", m = w ? text.toLocaleLowerCase().indexOf(w) : 0, start = Math.max(0, m - 80), end = start + 400;
  return `${start ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}
const cell = (v: string) => v.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
const excerpt = (text: string, limit: number) => { const v = text.replace(/\s+/g, " ").trim(); return v.length > limit ? `${v.slice(0, limit - 1)}…` : v; };
export const positionText = (r: KnowledgeRecord) =>
  [...new Set([r.role, r.category].filter((v): v is string => Boolean(v)).flatMap((v) => v.split(/[；·]/).map((p) => p.trim()).filter(Boolean)))].join("；");
export const institutionContactText = (inst: Institution) => !inst.contact ? "" :
  [`${inst.name}办公联系方式`, inst.contact.phone && `电话：${inst.contact.phone}`, inst.contact.email && `邮箱：${inst.contact.email}`, `来源：${inst.contact.source.url}`, `采集时间：${inst.contact.source.fetchedAt}`].filter(Boolean).join("\n");
const basicCategory = (value: string) => [...new Set(value.split("；").map((p) => {
  const t = p.trim();
  return !/当前位置|^首页|[>»→]/.test(t) ? t : (t.replace(/当前位置\s*[：:]?\s*/g, "").split(/\s+|[>»→]/).filter(Boolean).at(-1) ?? "");
}).filter((p) => p && !/^(首页|师资队伍|教师名录|系部|职称)$/.test(p)))].join("；");

function researchDirection(text: string): string {
  const v = text.replace(/[\u200b-\u200d\ufeff]/g, "").split(/(?:教授|讲授|开设|开授|主讲).{0,5}课程|(?:联系|联络|系)方式|联系(?:邮箱|电子邮箱|邮件|电话)|电子邮|邮箱|手机号|手机号码|电话号码|电话\s*[：:]|办公(?:地址|地点)|(?:同行评议期刊|代表性|代表|科研|学术|研究)?论文|(?:个人|教育|工作)(?:简介|简历|经历)|(?:社会|学术)兼职|主要获奖|科研项目|研究成果|主要学术(?:成果|成绩)|主持|承担|发表|出版|https?:|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|\b(?:Teaching|Courses?|Publications|Contact|E-?mail)\b|(?<!\d)(?:\+?86[-\s]?)?1[3-9]\d{9}(?!\d)|(?<!\d)(?:0\d{2,3}[-\s]?)?\d{7,8}(?!\d)/i)[0]!.replace(/[；;，,\s]+$/, "").trim();
  return excerpt(v, 160);
}
export function contactEmail(value: string): string {
  const text = value.replace(/\s*(?:\[\s*at\s*\]|\(\s*at\s*\)|（\s*at\s*）)\s*|\s+at\s+/gi, "@").replace(/\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\)|（\s*dot\s*）)\s*|\s+dot\s+/gi, ".");
  const m = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return m && !/^(?:\.{2,}|…)/.test(text.slice(m.index! + m[0].length)) && !/^(?:username|yourname|your\.name|example|xxx+)@/i.test(m[0]) ? m[0] : "";
}
export function basicTeacher(text: string, name = ""): { text: string; role: string; phone: string; email: string; office: string } {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const labeled = (labels: string) => {
    const pat = new RegExp(`(?:^|[\\s，。；;])(?:${labels})\\s*[：:]\\s*(.*)|^(?:${labels})$`, "i"), values: string[] = [];
    for (const [i, line] of lines.entries()) {
      const m = line.match(pat);
      if (!m) continue;
      const v = (m[1]?.trim() || lines[i + 1] || "").split(/(?:\s|[，。；;])(?:姓名|职称|职务|学系|电话|传真|联系邮箱|邮箱|电子邮箱|电子邮件|电子信箱|邮件|办公地址|办公地点|邮编|Email|E-mail|Mail|Phone|Fax|Office|Title|Position)\s*[：:]/i)[0]!.trim();
      if (v && !/^(?:电话|传真|联系邮箱|邮箱|电子邮箱|电子邮件|电子信箱|邮件|地址|办公地址|办公地点|邮编|职称|Email|E-mail|Mail|Phone|Fax|Office|Title|Position)\s*[：:]/i.test(v) && !/^(?:个人简介|个人简历|个人情况|研究方向|研究成果|教育经历|工作经历|联系方式)$/.test(v)) values.push(v);
    }
    return values;
  };
  const date = /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/, phonePat = /\+?[\d(（][\d\s()（）-]{6,}\d(?:\s*(?:转|ext\.?|extension)\s*\d+)?/gi;
  const phone = [...new Set(labeled("联系电话|办公电话|办公室电话|电话|手机|联系方式|联络方式|系方式|Phone|Telephone|Tel\\.?").flatMap((v) => v.match(phonePat) ?? []).map((v) => v.trim()).filter((v) => !date.test(v)))].join("；")
    || lines.slice(0, 6).find((l, i) => !date.test(l) && !/^(Fax|传真)/i.test(lines[i - 1] ?? "") && /^\+?[\d(（][\d\s()（）-]{6,}\d$/.test(l)) || "";
  const email = labeled("联系邮箱|电子邮箱|电子邮件|电子信箱|信箱|邮箱|邮件|联系方式|联络方式|系方式|Email|E-mail|E_mail|Mail").map(contactEmail).find(Boolean)
    ?? lines.slice(0, 25).map((l) => { const e = contactEmail(l); return e === l ? e : ""; }).find(Boolean) ?? "";
  const ov = labeled("办公地址|办公地点|办公室地址|办公室|Office(?: address)?")[0] ?? "";
  const office = ov && !/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(ov) && !/https?:|个人网页|个人主页|课题组主页/.test(ov) ? excerpt(ov, 100) : "";
  const heading = /^(?:主要)?(?:研究方向|研究领域|研究兴趣|研究内容|Research Interests|Research Areas|Research Fields)\s*(?:[：:]\s*(.*)|$)/i;
  const section = /^[★◆◇·•\d、.（）()\s]*(?:(?:主要|代表性|最新)?(?:个人简介|个人简历|教育|工作|经历|教学|研究成果|开设.{0,5}课程|开授.{0,5}课程|课程|科研|学术|成果|论文|著作|奖励|荣誉|项目|联系方式|电子邮|邮箱|电话|办公|招生|主持|承担|发表|出版|欢迎)|主要承担|Publications|Education|Teaching|Projects|Awards|Contact|Employment|Biography|Email|Tel)/i;
  let direction = "";
  for (const [i, line] of lines.entries()) {
    const m = line.match(heading);
    if (!m) continue;
    const c = m[1] && !section.test(m[1]) ? [researchDirection(m[1])].filter(Boolean) : [];
    for (const next of lines.slice(i + 1, i + 4)) { if (section.test(next) || heading.test(next)) break; const v = researchDirection(next); if (!v) break; c.push(v); }
    if (c.length) { direction = researchDirection(c.join("；")); break; }
  }
  const rank = /准聘副教授|准聘助理教授|长聘副教授|特聘教授|副教授|助理教授|教授|特任助理研究员|副研究员|助理研究员|专职研究员|特聘研究员|研究员|讲师|高级工程师|工程师|主任医师|副主任医师|主治医师|医师|博士后|院士|助教|Associate Professor|Assistant Professor|Professor|Lecturer/i;
  const lr = labeled("职称|专业技术职务|职务|Title|Position").find((v) => rank.test(v) || /院长|主任|书记|主管/.test(v)) ?? "";
  let role = lr && (rank.test(lr) || /院长|主任|书记|主管/.test(lr)) ? lr : "";
  if (!role) role = lines.slice(0, 25).find((l) => l.length < 60 && !/(?:教授|讲授|开设|开授).{0,5}课程/.test(l) && rank.test(l) && (l.match(rank)?.[0] === l || /^(?:[^|]+\|\s*)?(?:教授|副教授|助理教授|准聘|特聘|讲师|博士后|中科院院士|中国科学院院士)/.test(l))) ?? "";
  if (!role) role = text.match(/(?:现任|目前任|现为)[^。；\n]{0,80}/)?.[0]?.match(rank)?.[0] ?? "";
  if (!role) role = lines.find((l) => /^(?:教授|副教授|博士|文学博士|理学博士|工学博士)[，、,\s]/.test(l))?.match(rank)?.[0] ?? "";
  if (!role && name) {
    const ident = lines.slice(0, 25).find((l) => l.replace(/\s/g, "").startsWith(name.replace(/\s/g, "")))?.slice(0, 120).split(/[。；]/)[0];
    const m = ident?.match(rank);
    if (m && !/年|毕业|曾|晋升|获聘|入选/.test(ident!.slice(0, m.index))) role = m[0];
  }
  if (name && role.split("|")[0]?.replace(/\s/g, "") === name.replace(/\s/g, "")) role = role.split("|").slice(1).join("|").trim();
  return { text: direction, role: excerpt(role.split(/研究方向|研究领域|研究兴趣/)[0]!.replace(/[，、,\s]+$/, ""), 60), phone, email, office };
}
const basicOverview = (text: string) => excerpt(text.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length >= 35 && !/^(?:https?:|发布日期|发布时间|字体|当前位置)/.test(l)) ?? "", 400);
function institutionMarkdown(inst: Institution, snap: InstitutionSnapshot): string {
  const recs = snap.records.filter((r) => r.institutionId === inst.id), cov = snap.coverage.find((i) => i.institutionId === inst.id);
  const lines = [`# ${inst.name}`, "", `机构 ID：${inst.id}；分类：${inst.category}`, `快照时间：${snap.generatedAt}`, ...(inst.url ? [`官网：${inst.url}`] : []), ""];
  if (inst.contact) lines.push("## 办公联系方式", "", institutionContactText(inst).split("\n").slice(1).join("\n\n"), "");
  for (const r of recs.filter((i) => i.kind === "overview")) lines.push("## 学院简介", "", r.text, "", `来源：${r.source.url}`, "");
  const teachers = recs.filter((i) => i.kind === "teacher");
  if (teachers.length) {
    if (cov?.rosterSource) lines.push(`师资名录来源：${cov.rosterSource.url}`, "");
    lines.push("## 教师名录", "", "| 姓名 | 职称/身份 | 单位 | 电话 | 邮箱 | 办公地点 | 来源 |", "| --- | --- | --- | --- | --- | --- | --- |");
    for (const r of teachers) lines.push(`| ${cell(r.title)} | ${cell(positionText(r) || "职称待核对")} | ${cell(r.department ?? "—")} | ${cell(r.phone || "—")} | ${cell(r.email || "—")} | ${cell(r.office || "—")} | [来源](${r.source.url}) |`);
    lines.push("");
  }
  if (cov?.notes.length) lines.push("## 资料说明", "", ...cov.notes.map((n) => `- ${n}`), "");
  return lines.join("\n");
}
function decodeHtml(bytes: Uint8Array, contentType: string | null): string {
  const decl = (v: string) => v.match(/(?:^|;)\s*charset\s*=\s*["']?([\w-]+)["']?\s*(?:;|$)/i)?.[1];
  let charset = decl(contentType ?? "");
  if (!charset) {
    const $ = load(new TextDecoder().decode(bytes));
    for (const el of $("meta").toArray()) {
      const m = $(el), d = m.attr("charset")?.trim();
      charset = d && /^[\w-]+$/.test(d) ? d : m.attr("http-equiv")?.toLowerCase() === "content-type" ? decl(m.attr("content") ?? "") : undefined;
      if (charset) break;
    }
  }
  return new TextDecoder(charset ?? "utf-8").decode(bytes);
}
function extractText(html: string, selector: string): string {
  const $ = load(html), sel = $(selector), els = new Set(sel.toArray());
  const content = sel.filter((_, el) => !$(el).parents().toArray().some((p) => els.has(p))).clone();
  if (!content.length) throw new AppError("REMOTE_SCHEMA_CHANGED", `正文选择器未匹配：${selector}`);
  content.find("script,style,noscript,iframe,nav").remove(); content.find("br").replaceWith("\n"); content.find("p,div,li,tr,h1,h2,h3,h4,h5,section").append("\n");
  const text = content.toArray().map((el) => $(el).text()).join("\n").replace(/\u00a0/g, " ").split(/\r?\n/).map((l) => l.replace(/[\t ]+/g, " ").trim()).filter(Boolean).join("\n");
  if (!text) throw new AppError("REMOTE_SCHEMA_CHANGED", `正文为空：${selector}`);
  return text;
}
