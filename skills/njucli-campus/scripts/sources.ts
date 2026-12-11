import { load, type CheerioAPI } from "cheerio";
import { AppError } from "../../../src/core/errors.js";

const DATE_PATTERN = /(20\d{2})[年./-](\d{1,2})[月./-](\d{1,2})日?/;
const ATTACHMENT_PATH = /(?:\/_upload\/article\/|\/__local\/|\/DFS\/file\/)/i;
const ATTACHMENT_EXT = /\.(?:pdf|docx?|xlsx?|pptx?|zip|rar)(?:$|[?#])/i;

export const CAMPUS_SOURCE_IDS = [
  "nju", "academic-affairs", "graduate-school", "graduate-admission",
  "itsc", "youth-league", "research", "asset-management",
] as const;
export type CampusSourceId = (typeof CAMPUS_SOURCE_IDS)[number];

interface ListSelectors {
  container: string; item: string; link: string; title?: string; titleRemove?: string;
  date: string; next?: string; readDate?: (item: ReturnType<CheerioAPI>) => string;
}
interface ArticleSelectors { title: string; date: string; body: string; publisher?: string }
export interface CampusSectionContract { id: string; name: string; url: string; listUrl: (page: number) => URL }
export interface CampusSourceContract {
  id: CampusSourceId; name: string; origin: string; sections: CampusSectionContract[];
  parseArticles: (html: string, section: CampusSectionContract, requestUrl: URL, page: number) => CampusArticlePage;
  parseArticle: (html: string, articleId: string, requestUrl: URL) => CampusArticle;
}
export interface CampusArticleSummary { articleId: string; title: string; publishedOn: string; url: string }
export interface CampusArticlePage { items: CampusArticleSummary[]; nextPage: number | null }
export interface CampusArticle extends CampusArticleSummary {
  publisher: string | null; content: string; attachments: Array<{ title: string; url: string }>;
}

const WEBPLUS_LIST: ListSelectors = {
  container: ".col_news_list ul.news_list", item: "li.news", link: ".news_title a",
  date: ".news_meta", next: ".wp_paging a.next[href]",
};
const WEBPLUS_ARTICLE: ArticleSelectors = {
  title: "h1.arti_title", date: ".arti_metas .arti_update",
  publisher: ".arti_metas .arti_publisher", body: ".wp_articlecontent",
};

function htmlSource(
  id: CampusSourceId, name: string, rawOrigin: string,
  sections: Array<{ id: string; name: string; path: string; firstOnly?: boolean }>,
  list: ListSelectors = WEBPLUS_LIST, article: ArticleSelectors = WEBPLUS_ARTICLE,
): CampusSourceContract {
  const origin = `${new URL(rawOrigin).origin}/`;
  const mapped: CampusSectionContract[] = sections.map(({ id: sid, name: sname, path, firstOnly }) => {
    const url = new URL(path, origin).href;
    return {
      id: sid, name: sname, url,
      listUrl: firstOnly
        ? (page) => { if (page !== 1) throw new AppError("INVALID_INPUT", "该栏目当前仅支持读取第一页"); return new URL(url); }
        : (page) => { const u = new URL(url); if (page !== 1) u.pathname = u.pathname.replace(/\.htm$/, `${page}.htm`); return u; },
    };
  });
  const contract: CampusSourceContract = {
    id, name, origin, sections: mapped,
    parseArticles: (html, section, requestUrl, page) => parseHtmlList(html, contract, section, requestUrl, page, list),
    parseArticle: (html, articleId, requestUrl) => parseHtmlArticle(html, contract, articleId, requestUrl, article),
  };
  return contract;
}

const ASSET_HTML: ArticleSelectors = {
  title: ".content h2.title", date: ".content .msg .time",
  publisher: "meta[name='ContentSource']", body: ".content .words#word",
};

const CONTRACTS: Record<CampusSourceId, CampusSourceContract> = {
  nju: htmlSource("nju", "南京大学", "https://www.nju.edu.cn", [{ id: "news", name: "南大新闻", path: "/xww/zhxw.htm", firstOnly: true }], {
    container: ".kxyj ul.flex", item: ":scope > li", link: "a.flex[href]", title: ".kxdt-r h3", titleRemove: "i", date: ".kxdt-l",
    readDate: (item) => `${item.find(".kxdt-l span").first().text().trim()}-${item.find(".kxdt-l p").first().text().trim()}`,
  }, {
    title: ".new-cont > h2, .new-cont form > h2", date: ".cont-tit .ardate",
    publisher: ".cont-tit .arauthor", body: ".article .v_news_content",
  }),
  "academic-affairs": htmlSource("academic-affairs", "南京大学本科生院", "https://jw.nju.edu.cn", [{ id: "notifications", name: "公告通知", path: "/ggtz/list.htm" }]),
  "graduate-school": htmlSource("graduate-school", "南京大学研究生院", "https://grawww.nju.edu.cn", [{ id: "notifications", name: "动态通知", path: "/905/list.htm" }], {
    ...WEBPLUS_LIST, date: ".news_date",
    readDate: (item) => `${item.find(".news_days").first().text().trim()}-${item.find(".news_year").first().text().trim()}`,
  }),
  "graduate-admission": htmlSource("graduate-admission", "南京大学研究生招生网", "https://yzb.nju.edu.cn", [
    { id: "master", name: "硕士最新通知", path: "/47863/list.htm" },
    { id: "doctoral", name: "博士最新通知", path: "/47865/list.htm" },
  ]),
  itsc: htmlSource("itsc", "南京大学信息化建设管理服务中心", "https://itsc.nju.edu.cn", [{ id: "notifications", name: "通知公告", path: "/tzgg/list.htm" }]),
  "youth-league": htmlSource("youth-league", "共青团南京大学委员会", "https://tuanwei.nju.edu.cn", [{ id: "notifications", name: "公告通知", path: "/ggtz/list.htm" }]),
  research: htmlSource("research", "南京大学科学技术研究院", "https://scit.nju.edu.cn", [{ id: "notifications", name: "通知公告", path: "/10916/listm.htm" }], {
    container: "ul.wp_article_list", item: "li.list_item", link: ".Article_Title a",
    date: ".Article_PublishDate", next: ".wp_paging a.next[href]",
  }, { title: "h1.arti-title", date: ".arti-metas .arti-update", body: ".wp_articlecontent" }),
  "asset-management": (() => {
    const base = htmlSource("asset-management", "南京大学资产管理处", "https://zcc.nju.edu.cn", [{ id: "notifications", name: "通知公告", path: "/sy/tzzhxx/index.html" }], WEBPLUS_LIST, ASSET_HTML);
    base.sections[0]!.listUrl = () => new URL("https://zcc.nju.edu.cn/sy/tzzhxx/index.html");
    base.parseArticles = (html, section, requestUrl, page) => {
      const pages = parseAssignedJson(html, "var dataList=", "var pagesData=") as { infolist: { title: string; url: string; daytime: string }[] }[];
      const pageData = pages[page - 1];
      if (!pageData) throw new AppError("INVALID_INPUT", `asset-management 页面只公开了前 ${pages.length} 页数据`);
      const { pageTotal } = parseAssignedJson(html, "var pagesData=", "var pageTotal=") as { pageTotal: number };
      const items: CampusArticleSummary[] = [];
      for (const raw of pageData.infolist) {
        const articleUrl = resolveListedUrl(raw.url, requestUrl, base.origin);
        if (!articleUrl) continue;
        items.push({
          articleId: encodeArticleId("asset-management", section.id, articleUrl),
          title: raw.title.replace(/\s+/g, " ").trim(),
          publishedOn: parsePublishedOn(raw.daytime, "asset-management", "article-list"),
          url: articleUrl.href,
        });
      }
      return { items, nextPage: page < Math.min(pageTotal, pages.length) ? page + 1 : null };
    };
    return base;
  })(),
};

export function listCampusSources() {
  return CAMPUS_SOURCE_IDS.map((key) => {
    const { id, name, origin, sections } = CONTRACTS[key];
    return { id, name, origin, sections: sections.map(({ id: sid, name: sname, url }) => ({ id: sid, name: sname, url })) };
  });
}

export function getCampusSource(source: string): CampusSourceContract {
  if (!Object.hasOwn(CONTRACTS, source)) {
    throw new AppError("INVALID_INPUT", `不支持的 campus source: ${source}`, { details: { allowed: CAMPUS_SOURCE_IDS } });
  }
  return CONTRACTS[source as CampusSourceId];
}

export function decodeArticleId(articleId: string, source: CampusSourceContract, section: string): URL {
  const prefix = `article:${source.id}:${section}:`;
  if (!articleId.startsWith(prefix)) throw new AppError("INVALID_INPUT", `文章 ID 不属于 source ${source.id}`);
  const path = Buffer.from(articleId.slice(prefix.length), "base64url").toString("utf8");
  if (!path.startsWith("/") || path.startsWith("//")) throw new AppError("INVALID_INPUT", "文章 ID 中的路径无效");
  return new URL(path, source.origin);
}

export function schemaChanged(source: CampusSourceId, contract: string, missing: string): AppError {
  return new AppError("REMOTE_SCHEMA_CHANGED", `${source} 的页面结构与 ${contract} 契约不一致`, { details: { source, contract, missing } });
}

function parseHtmlList(html: string, source: CampusSourceContract, section: CampusSectionContract, requestUrl: URL, page: number, sel: ListSelectors): CampusArticlePage {
  const $ = load(html);
  const container = $(sel.container).first();
  if (!container.length) throw schemaChanged(source.id, "article-list", "list container");
  const items: CampusArticleSummary[] = [];
  container.find(sel.item).each((index, el) => {
    const item = $(el);
    const link = item.find(sel.link).first();
    const href = link.attr("href")?.trim();
    const titleEl = sel.title ? item.find(sel.title).first() : link;
    const clone = titleEl.clone();
    if (sel.titleRemove) clone.find(sel.titleRemove).remove();
    const title = inline(titleEl.attr("title") ?? clone.text());
    const dateText = sel.readDate ? sel.readDate(item) : item.find(sel.date).first().text();
    if (!href || !title) throw schemaChanged(source.id, "article-list", `item ${index + 1} link`);
    const articleUrl = resolveListedUrl(href, requestUrl, source.origin);
    if (articleUrl) items.push({ articleId: encodeArticleId(source.id, section.id, articleUrl), title, publishedOn: parsePublishedOn(dateText, source.id, "article-list"), url: articleUrl.href });
  });
  return { items, nextPage: sel.next && $(sel.next).length > 0 ? page + 1 : null };
}

function parseHtmlArticle(html: string, source: CampusSourceContract, articleId: string, requestUrl: URL, sel: ArticleSelectors): CampusArticle {
  const $ = load(html);
  const titleEl = $(sel.title).first();
  const body = $(sel.body).first();
  const dateEl = $(sel.date).first();
  const title = inline(titleEl.text() || titleEl.attr("content") || "");
  if (!title) throw schemaChanged(source.id, "article-detail", "title");
  if (!dateEl.length) throw schemaChanged(source.id, "article-detail", "published date");
  if (!body.length) throw schemaChanged(source.id, "article-detail", "content container");

  const bodyClone = body.clone();
  bodyClone.find("script, style, noscript").remove();
  bodyClone.find("br").replaceWith("\n");
  bodyClone.find("p, li, h1, h2, h3, h4, tr").each((_, el) => { $(el).append("\n"); });
  const content = bodyClone.text().replace(/\u00a0/g, " ").split(/\n+/).map(inline).filter(Boolean).join("\n");

  const pubEl = sel.publisher ? $(sel.publisher).first() : null;
  const publisher = inline(pubEl ? (pubEl.attr("content") ?? pubEl.text()) : "").replace(/^(?:发布者|作者|来源)\s*[：:]\s*/, "").trim() || null;
  const attachments = new Map<string, { title: string; url: string }>();
  body.find("a[href], [pdfsrc]").each((_, el) => {
    const node = $(el);
    const pdf = node.attr("pdfsrc");
    const href = pdf ?? node.attr("href")!;
    if (!pdf && !ATTACHMENT_PATH.test(href) && !ATTACHMENT_EXT.test(href)) return;
    const url = resolveHttps(href, requestUrl);
    const attTitle = inline(pdf ? node.attr("id") ?? "" : node.attr("title") ?? node.text()) || decodeURIComponent(url.pathname.split("/").at(-1) ?? "附件");
    if (!attachments.has(url.href)) attachments.set(url.href, { title: attTitle, url: url.href });
  });

  return {
    articleId, title,
    publishedOn: parsePublishedOn(dateEl.attr("content") ?? dateEl.text(), source.id, "article-detail"),
    publisher, content, attachments: [...attachments.values()], url: requestUrl.href,
  };
}

function parseAssignedJson(html: string, startMarker: string, endMarker: string): unknown {
  const start = html.indexOf(startMarker);
  const end = start < 0 ? -1 : html.indexOf(endMarker, start + startMarker.length);
  if (start < 0 || end < 0) throw schemaChanged("asset-management", "article-list", startMarker);
  return JSON.parse(html.slice(start + startMarker.length, end).replace(/;\s*$/, "").trim()) as unknown;
}

const inline = (value: string) => value.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
const encodeArticleId = (source: CampusSourceId, section: string, url: URL) =>
  `article:${source}:${section}:${Buffer.from(`${url.pathname}${url.search}`, "utf8").toString("base64url")}`;
const resolveHttps = (value: string, base: URL) => { const u = new URL(value, base); u.protocol = "https:"; u.hash = ""; return u; };
const resolveListedUrl = (value: string, base: URL, origin: string) => { const u = resolveHttps(value, base); return u.host === new URL(origin).host ? u : null; };

function parsePublishedOn(value: string, source: CampusSourceId, contract: string): string {
  const match = inline(value).match(DATE_PATTERN);
  if (!match?.[1] || !match[2] || !match[3]) throw schemaChanged(source, contract, "published date");
  const normalized = `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
  const parsed = new Date(`${normalized}T00:00:00Z`);
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== normalized) throw schemaChanged(source, contract, "valid published date");
  return normalized;
}
