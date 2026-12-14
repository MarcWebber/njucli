import { z } from "zod";
import type { SkillRuntime } from "../../../src/app/runtime.js";
import { type BrowserSession, withBrowserSession } from "../../../src/auth/browser-session.js";
import type { AuthSessionDriver } from "../../../src/auth/types.js";
import { campusVpnUrl, createCampusVpnFetch } from "../../../src/auth/webvpn.js";
import { parseCampusDate } from "../../../src/core/dates.js";
import { AppError } from "../../../src/core/errors.js";
import { requiredText } from "../../../src/core/guards.js";
import type { FetchLike } from "../../../src/core/types.js";

const OPAC_BASE = "https://opac.nju.edu.cn", OPAC_GROUP = "200027";
const OPAC_LOGIN = `https://authserver.nju.edu.cn/authserver/login?service=${encodeURIComponent("http://opac.nju.edu.cn:8081/CASSSO2/caslogin.jsp")}`;
export const LIBRARY_SEARCH_FIELDS = ["all", "title", "author", "isbn", "callno"] as const;
export type LibrarySearchField = typeof LIBRARY_SEARCH_FIELDS[number];
const SEARCH_FIELDS = { all: "keyWord", title: "title", author: "author", isbn: "isbn", callno: "callNo" };

const text = z.string().trim().min(1), id = z.number().int().positive();
export const libraryRequestInput = z.object({
  recordId: text, callNo: text, campusId: id, locationId: id, libCode: text,
  takeCampusId: id, takeLocationId: id, takeLibCode: text, phone: z.string(), email: z.string(), vol: z.string().optional(),
});
export const libraryPhone = z.string().trim().regex(/^1\d{10}$/, "填写本人手机号");
export const libraryPhoneCode = z.string().trim().regex(/^(?:\d{4}|\d{6})$/, "填写本次官方短信验证码");

export interface LibraryHolding { callNumber: string; library: string | null; location: string; shelfMark: string | null; status: string; available: boolean }
export interface LibraryBookDetail { bookId: string; title: string; author: string | null; callNumbers: string[]; totalCopies: number; availableCopies: number; holdings: LibraryHolding[] }
export interface LibrarySearchPage { total: number; items: Omit<LibraryBookDetail, "holdings">[] }
export interface LibraryLoan { loanId: string; title: string; dueOn: string; overdue: boolean }
export type LibraryServices = ReturnType<typeof createLibraryServices>;

async function opacTransport(session: BrowserSession) {
  try {
    const res = await session.request(OPAC_BASE), body = await res.text();
    if (res.ok && !body.includes("请使用南大VPN访问")) return { request: session.request, site: OPAC_BASE, vpn: false };
  } catch { /* A protected VPN route uses its own valid TLS endpoint. */ }
  const site = campusVpnUrl(OPAC_BASE).href, res = await session.request(site);
  if (!res.ok || new URL(res.url).hostname !== new URL(site).hostname) {
    throw new AppError("VPN_REQUIRED", "请先登录南大 VPN 后访问图书馆", { details: { url: "https://vpn.nju.edu.cn/" } });
  }
  return { request: createCampusVpnFetch(session.request, ["opac.nju.edu.cn"]), site, vpn: true };
}

export const opacSessionDriver: AuthSessionDriver = {
  probe: (a) => withBrowserSession(a, true, async (s) => {
    const t = await opacTransport(s);
    return new NjuOpacClient(t.request, await s.cookie(t.site, "jwt")).hasSession();
  }),
  login: (a) => withBrowserSession(a, false, async (s) => {
    const t = await opacTransport(s), page = await s.page();
    const login = t.vpn ? campusVpnUrl("http://opac.nju.edu.cn:8081/CASSSO2/caslogin.jsp").href : OPAC_LOGIN;
    const hosts = [new URL(t.site).hostname, ...(t.vpn ? [campusVpnUrl("http://opac.nju.edu.cn").hostname] : [])];
    await s.login(login, (u) => hosts.includes(u.hostname));
    const ext = new URL(page.url()).hash.match(/^#\/loginExternal\/([^/]+)\/([^/?]+)/);
    const token = ext?.[2] === "jwtOpacAuth" ? decodeURIComponent(ext[1]!) : await s.cookie(t.site, "jwt");
    if (token && ext) await page.context().addCookies([{ name: "jwt", value: token, url: t.site, sameSite: "Lax", secure: true }]);
    if (!token) throw new AppError("AUTH_RESTORE_FAILED", "图书馆回调未返回读者票据");
    return new NjuOpacClient(t.request, token).hasSession();
  }),
};

export function createLibraryServices(runtime: SkillRuntime) {
  const withPublic = async <T>(op: (c: NjuOpacClient) => Promise<T>) =>
    withBrowserSession(await runtime.accountStore.current(), true, async (s) => op(new NjuOpacClient((await opacTransport(s)).request)));
  const withReader = <T>(op: (c: NjuOpacClient) => Promise<T>) => runtime.withBrowser("opac", async (s) => {
    const t = await opacTransport(s);
    return op(new NjuOpacClient(t.request, await s.cookie(t.site, "jwt")));
  });
  return { withPublic, withReader, loans: (page?: number, pageSize?: number) => withReader((c) => c.loans(page, pageSize)) };
}

export class NjuOpacClient {
  constructor(private readonly fetch: FetchLike, private readonly token?: string) {}

  async search(query: string, field: LibrarySearchField = "all", page = 1, pageSize = 20): Promise<LibrarySearchPage> {
    const data = await this.json<{ numFound: number; searchResult: Array<{ recordId: number; title: string; author: string | null; callNo: string[] | null; isbn: string | null }> }>("/find/unify/indexSearch", {
      searchFieldContent: requiredText(query, "query"), searchField: SEARCH_FIELDS[field],
      matchMode: field === "callno" ? "3" : field === "author" || field === "isbn" ? "1" : "2", sortField: "relevance", sortClause: "asc", page, rows: pageSize, indexSearch: 1,
    });
    const counts = data.searchResult.length ? await this.json<Record<string, { pCount: number; onShelfCount: number }>>("/find/unify/getPItemAndOnShelfCountAndDuxiuImageUrl",
      { items: data.searchResult.map((r) => ({ recordId: r.recordId, title: r.title, isbn: r.isbn })) }) : {};
    return { total: data.numFound, items: data.searchResult.map((r) => ({
      bookId: String(r.recordId), title: r.title, author: r.author, callNumbers: r.callNo ?? [],
      totalCopies: counts[r.recordId]!.pCount, availableCopies: counts[r.recordId]!.onShelfCount,
    })) };
  }

  async holdings(bookId: string): Promise<LibraryHolding[]> {
    const recordId = requiredText(bookId, "bookId"), holdings: LibraryHolding[] = [];
    for (let page = 1, pages = 1; page <= pages; page++) {
      const data = await this.json<{ totalCount: number; list: Array<{ callNo: string; libName: string; locationName: string; shelfNo: string | null; processType: string; processTypeCode: string; circAttr: string }> }>("/find/physical/groupitems",
        { recordId, page, rows: 10, entrance: null, isUnify: true, sortType: 0, callNo: "" });
      pages = Math.ceil(data.totalCount / 10);
      holdings.push(...data.list.map((r) => ({
        callNumber: r.callNo, library: r.libName, location: r.locationName, shelfMark: r.shelfNo || null,
        status: r.processType, available: r.processTypeCode === "411" && r.circAttr === "0",
      })));
    }
    return holdings;
  }

  async book(bookId: string): Promise<LibraryBookDetail> {
    const id = requiredText(bookId, "bookId");
    const [data, holdings] = await Promise.all([this.json<{ clearTitle: string; authorOther: string | null }>(`/find/searchResultDetail/getDetail?recordId=${encodeURIComponent(id)}`), this.holdings(id)]);
    return { bookId: id, title: data.clearTitle, author: data.authorOther, callNumbers: [...new Set(holdings.map((e) => e.callNumber))],
      totalCopies: holdings.length, availableCopies: holdings.filter((e) => e.available).length, holdings };
  }

  async hasSession(): Promise<boolean> {
    if (!this.token) return false;
    try { await this.json("/find/loanInfo/loanList", { page: 1, rows: 1, searchType: 1, searchContent: "", sortType: 0, startDate: null, endDate: null }); return true; }
    catch (err) { if (err instanceof AppError && err.code === "AUTH_REQUIRED") return false; throw err; }
  }

  async loans(page = 1, pageSize = 50): Promise<LibraryLoan[]> {
    if (!this.token) throw opacAuthRequired();
    const data = await this.json<{ searchResult: Array<{ loanId: string | number; title: string; normReturnDate: string }> }>("/find/loanInfo/loanList",
      { page, rows: pageSize, searchType: 1, searchContent: "", sortType: 0, startDate: null, endDate: null });
    const today = parseCampusDate("today");
    return data.searchResult.map((r) => { const dueOn = r.normReturnDate.slice(0, 10); return { loanId: String(r.loanId), title: r.title, dueOn, overdue: dueOn < today }; });
  }

  async renew(loanId: string) {
    const find = async () => { for (let p = 1; ; p++) { const l = await this.loans(p, 100), hit = l.find((r) => r.loanId === loanId); if (hit || l.length < 100) return hit; } };
    const before = await find();
    if (!before) throw new AppError("NOT_FOUND", "本人在借列表中没有该 loanId");
    const result = await this.json<{ success: number; fail: number; result: unknown }>("/find/lendbook/reNew", { loanIds: [loanId] });
    if (result.fail > 0) throw new AppError("REMOTE_UNAVAILABLE", "图书馆未接受续借", { details: { result } });
    const loan = await find();
    if (!loan || loan.dueOn <= before.dueOn) throw new AppError("REMOTE_UNAVAILABLE", "续借已提交，应还日期回读未确认延长，请查询 loans 后再操作", { details: { loanId, result } });
    return { previousDueOn: before.dueOn, loan };
  }

  async contacts() {
    const d = await this.json<{ phone: string; phoneFlag: string; mail: string; emailFlag: string }>("/find/userInfo/getContactMess", {});
    return { phone: d.phone, phoneVerified: d.phoneFlag === "1", email: d.mail, emailVerified: d.emailFlag === "1" };
  }
  private readerId = async () => String((await this.json<{ user: { userId: string | number } }>("/find/userInfo/getUserInfo")).user.userId);
  async sendPhoneCode(phone: string) {
    await this.json(`/find/userInfo/sendPhonenumber?${new URLSearchParams({ groupCode: OPAC_GROUP, userId: await this.readerId(), number: phone })}`);
    return { sent: true, phoneMasked: `${phone.slice(0, 3)}****${phone.slice(-4)}` };
  }
  async sendEmailVerification(email: string) {
    await this.json(`/find/userInfo/checkMail?${new URLSearchParams({ userId: await this.readerId(), mail: email })}`);
    return { sent: true, verification: "请在本人邮箱中打开本次图书馆验证链接，再查询 contacts 确认状态" };
  }
  async verifyPhone(phone: string, code: string) {
    await this.json(`/find/userInfo/checkPhonenumber?${new URLSearchParams({ userId: await this.readerId(), number: phone, code })}`);
    const contact = await this.contacts();
    if (!contact.phoneVerified) throw new AppError("REMOTE_UNAVAILABLE", "验证码已提交，回读未确认手机号已验证，请查询 contacts 后再操作");
    return { verified: true, contact };
  }
  requestOptions = (bookId: string) =>
    this.json<{ totalCount: number; list: Record<string, unknown>[]; user: { userId: string | number; [k: string]: unknown } }>("/find/physical/getRequestAndEnreustList",
      { page: 1, rows: 100, entrance: null, recordId: requiredText(bookId, "bookId") });
  pickupLocations = (bookId: string, callNo: string) =>
    this.json<Record<string, unknown>>(`/find/request/getVol?${new URLSearchParams({ recordId: requiredText(bookId, "bookId"), callNo: requiredText(callNo, "callNo") })}`);

  requests(page = 1, pageSize = 20) {
    if (!this.token) throw opacAuthRequired();
    return this.json<{ total: number; list: Array<{ requestId: string | number; [k: string]: unknown }> }>("/find/subtenancy/requestManager",
      { requestType: null, physicaRequestType: null, page, rows: pageSize, sortType: "" });
  }
  private async allRequests() {
    const rows: Array<{ requestId: string | number; [k: string]: unknown }> = [];
    for (let page = 1; ; page++) { const r = await this.requests(page, 100); rows.push(...r.list); if (rows.length >= r.total || !r.list.length) return rows; }
  }
  async request(requestId: string) {
    if (!(await this.allRequests()).some((r) => String(r.requestId) === requestId)) throw new AppError("NOT_FOUND", "本人请求列表中没有该 requestId");
    return this.json<Record<string, unknown>>(`/find/subtenancy/requestDetl?requestId=${encodeURIComponent(requestId)}`);
  }
  async submitRequest(type: 0 | 1, input: z.infer<typeof libraryRequestInput>) {
    const opts = await this.requestOptions(input.recordId), before = new Set((await this.allRequests()).map((r) => String(r.requestId)));
    await this.json("/find/subtenancy/subscribeAndEntrust", { ...input, userId: opts.user.userId, type, noticeType: "2", takeAddress: "", userKeepDay: null, forceApply: 0, hardApply: 0 });
    const created = (await this.allRequests()).filter((r) => !before.has(String(r.requestId)));
    if (created.length !== 1) throw new AppError("REMOTE_UNAVAILABLE", "请求已提交，本人请求回读未唯一确认新增记录，请查询 requests 后再操作");
    return created[0]!;
  }
  async cancelRequest(requestId: string) {
    const before = (await this.allRequests()).find((r) => String(r.requestId) === requestId);
    if (!before) throw new AppError("NOT_FOUND", "本人请求列表中没有该 requestId");
    await this.json(`/find/subtenancy/requestCancel?requestId=${encodeURIComponent(requestId)}`);
    const after = (await this.allRequests()).find((r) => String(r.requestId) === requestId);
    if (after && JSON.stringify(after) === JSON.stringify(before)) throw new AppError("REMOTE_UNAVAILABLE", "取消已提交，本人请求回读未确认变化，请查询 requests 后再操作");
    return { requestId, cancelled: true, request: after ?? null };
  }

  private async json<T>(path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { groupCode: OPAC_GROUP };
    if (this.token) headers.jwtOpacAuth = this.token;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await this.fetch(new URL(path, OPAC_BASE), { headers, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });
    const text = await res.text();
    if (res.status === 403 && text.includes("请使用南大VPN访问")) throw new AppError("VPN_REQUIRED", "当前网络无法访问图书馆，请连接校园网或学校官方 VPN", { details: { url: "https://vpn.nju.edu.cn/" } });
    if (res.status === 401 || res.status === 403 || new URL(res.url).hostname === "authserver.nju.edu.cn") throw opacAuthRequired();
    if (!res.ok) throw new Error(`图书馆 OPAC 返回 HTTP ${res.status}`);
    const result = JSON.parse(text) as { success: boolean; errCode: number; message: string; data: T };
    if (result.errCode === 401 || result.errCode === 403) throw opacAuthRequired();
    if (!result.success) throw new AppError(/验证手机号|验证.*邮箱|验证通知方式/.test(result.message) ? "USER_ACTION_REQUIRED" : "REMOTE_UNAVAILABLE", result.message, {
      details: { remoteCode: result.errCode, url: `${OPAC_BASE}/#/personalCenter` },
    });
    return result.data;
  }
}

const opacAuthRequired = () => new AppError("AUTH_REQUIRED", "请完成图书馆读者登录", { authCommand: "njucli auth login opac" });
