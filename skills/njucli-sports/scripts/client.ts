import { createHash } from "node:crypto";
import type { SkillRuntime } from "../../../src/app/runtime.js";
import { parseCampusDate } from "../../../src/core/dates.js";
import { AppError } from "../../../src/core/errors.js";
import type { FetchLike, FetchResponse } from "../../../src/core/types.js";
import { fitnessResults } from "./fitness.js";

export const SPORTS_API_BASE_URL = "https://ggtypt.nju.edu.cn/venue-server";
// Public client constants observed in reference code; neither value is a user secret.
const APP_KEY = "8fceb735082b5a529312040b58ea780b", SIGN_CONST = "c640ca392cd45fb3a55b00a63a86c618";
export const RESERVATION_STATES = { 1: "available", 2: "unavailable", 3: "unpaid", 4: "occupied" } as const;
export const BOOKING_STATES = { 1: "active", 2: "cancelled" } as const;

type RemoteId = string | number;
type SignParam = readonly [key: string, value: string];
export interface SportsIdentity { userId: RemoteId; role: RemoteId; username: string }
export interface SportsVenueSiteSummary {
  siteId: string; campus: string; venue: string; name: string; sportId: string | null; sport: string | null; openStart: string | null; openEnd: string | null;
}
export interface SportsBookingSummary {
  bookingId: string; tradeNo: string | null; campus: string | null; venue: string | null; site: string | null;
  reservationDate: string; reservationDetail: string | null; status: typeof BOOKING_STATES[keyof typeof BOOKING_STATES];
}
export interface SportsSlotSchedule {
  date: string; reservationDates: string[]; requiresVerification: boolean; boundMobileRequired: boolean; buddyMin: number; buddyMax: number;
  slots: Array<{ timeId: string; startAt: string; endAt: string; spaces: Array<{ spaceId: string; groupId: string | null; fee: number | null; name: string; state: typeof RESERVATION_STATES[keyof typeof RESERVATION_STATES] }> }>;
}
export type SportsServices = ReturnType<typeof createSportsServices>;

function sportsHeaders(path: string, params: readonly SignParam[], ts: string): Record<string, string> {
  const sorted = params.filter(([, v]) => v.length > 0).slice().sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const sign = createHash("md5").update([SIGN_CONST, path, ...sorted.flatMap(([k, v]) => [k, v]), ts, " ", SIGN_CONST].join(""), "utf8").digest("hex");
  return { "app-key": APP_KEY, timestamp: ts, sign };
}

export async function exchangeSportsAccessToken(fetch: FetchLike, options: { onIdentity?: (id: SportsIdentity) => void } = {}): Promise<string> {
  const ssoUrl = `https://authserver.nju.edu.cn/authserver/login?service=${encodeURIComponent(`${SPORTS_API_BASE_URL}/sso/manageLogin`)}`;
  const landing = await rawReq(fetch, ssoUrl), landingUrl = new URL(landing.url);
  if (landingUrl.hostname === "authserver.nju.edu.cn") throw authError("AUTH_REQUIRED", "统一身份认证或体育场馆会话已失效");
  const oauthToken = landingUrl.searchParams.get("oauth_token");
  if (!oauthToken) throw new AppError("AUTH_REFRESH_FAILED", "体育场馆登录没有返回一次性授权码", { hint: "运行 njucli auth login sports", authCommand: "njucli auth login sports" });
  const post = async <T>(path: string, form: readonly SignParam[], extra: Record<string, string>) => {
    const res = await rawReq(fetch, `${SPORTS_API_BASE_URL}${path}`, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...sportsHeaders(path, form, String(Date.now())), ...extra },
      body: new URLSearchParams(form.map(([k, v]) => [k, v])).toString(),
    });
    const env = JSON.parse(await res.text()) as { code: number; message?: string; data: T };
    if (env.code === 401 || env.code === 403) throw authError("AUTH_REQUIRED", "统一身份认证或体育场馆会话已失效");
    if (env.code !== 200) throw new Error(env.message ?? `体育场馆登录失败 (${env.code})`);
    return env.data;
  };
  type LoginData = { token: { access_token: string }; roles: { id: RemoteId }[]; userId?: RemoteId; role?: RemoteId; username?: string };
  const login = await post<LoginData>("/api/login", [], { "oauth-token": oauthToken }), role = login.roles[0];
  const final = role ? await post<LoginData>("/roleLogin", [["roleid", String(role.id)]], { cgAuthorization: login.token.access_token }) : login;
  if (options.onIdentity) {
    if ((typeof final.userId !== "string" && typeof final.userId !== "number") || (typeof final.role !== "string" && typeof final.role !== "number") || typeof final.username !== "string" || !final.username) {
      throw new AppError("REMOTE_SCHEMA_CHANGED", "体育场馆登录未返回可核对的本人身份");
    }
    options.onIdentity({ userId: final.userId, role: final.role, username: final.username });
  }
  return final.token.access_token;
}

export function createSportsServices({ withBrowser }: SkillRuntime) {
  const run = <T>(op: (c: SportsClient) => Promise<T>): Promise<T> => {
    let client: SportsClient;
    return withBrowser("sports", () => op(client), async (s) => {
      let identity: SportsIdentity | undefined;
      client = new SportsClient(s.request, await exchangeSportsAccessToken(s.request, { onIdentity: (v) => { identity = v; } }), identity);
      return true;
    });
  };
  return {
    run,
    fitnessResults: () => withBrowser("sso", (s) => fitnessResults(s.request)),
    bookings: (page?: number, size?: number) => run((c) => c.listBookings(page, size)),
    reservationLink: async (venueSiteId: string, date: string) => ({
      url: `https://ggtypt.nju.edu.cn/venue/venue-reservation/${encodeURIComponent(venueSiteId)}`, venueSiteId, date: parseCampusDate(date),
    }),
    cancellationLink: async (bookingId: string) => ({ url: "https://ggtypt.nju.edu.cn/venue/orders", bookingId }),
  };
}

interface Venue { id: RemoteId; campusName: string; venueName: string; siteName: string; sportName?: string | null; sportType?: RemoteId | null; openStartDate?: string | null; openEndDate?: string | null }
interface Booking { id: RemoteId; tradeNo?: string; orderRoleId?: RemoteId; orderUserId?: RemoteId; campusName?: string | null; venueName?: string | null; siteName?: string | null; reservationDate: string; reservationDateDetail?: string | null; orderStatus: keyof typeof BOOKING_STATES }

export class SportsClient {
  constructor(private readonly fetch: FetchLike, private readonly token: string, private readonly identity?: SportsIdentity) {}

  async listVenues(sportType?: RemoteId): Promise<SportsVenueSiteSummary[]> {
    const data = await this.get<{ venueSiteInfo: Record<string, Venue[]> }>("/api/reservation/campus/venue/info", sportType === undefined ? [] : [["sportType", String(sportType).trim()]]);
    return Object.values(data.venueSiteInfo).flat().map(venue).sort((a, b) =>
      a.campus.localeCompare(b.campus, "zh-CN") || a.venue.localeCompare(b.venue, "zh-CN") || a.name.localeCompare(b.name, "zh-CN") || a.siteId.localeCompare(b.siteId));
  }
  getVenue = async (venueSiteId: RemoteId) => venue(await this.get<Venue>(`/api/front/website/venue_sites/${encodeURIComponent(String(venueSiteId).trim())}`));

  async listSlots(venueSiteId: RemoteId, dateInput: string): Promise<SportsSlotSchedule> {
    const date = parseCampusDate(dateInput);
    const d = await this.get<{
      spaceTimeInfo: { id: RemoteId; beginTime: string; endTime: string }[];
      reservationDateSpaceInfo: Record<string, ({ id: RemoteId; spaceName: string; venueSpaceGroupId?: RemoteId } & Record<string, unknown>)[]>;
      reservationDateList: string[]; orderParamView: { isCaptchaCheck: number; isForceBindMobile: number }; siteParam: { buddyNumMin: number; buddyNumMax: number };
    }>("/api/reservation/day/info", [["venueSiteId", String(venueSiteId).trim()], ["searchDate", date], ["hasReserveInfo", "1"]]);
    const spaces = d.reservationDateSpaceInfo[date] ?? [];
    return {
      date, reservationDates: d.reservationDateList, requiresVerification: d.orderParamView.isCaptchaCheck === 1,
      boundMobileRequired: d.orderParamView.isForceBindMobile === 1, buddyMin: d.siteParam.buddyNumMin, buddyMax: d.siteParam.buddyNumMax,
      slots: d.spaceTimeInfo.map((t) => ({
        timeId: String(t.id), startAt: t.beginTime, endAt: t.endTime,
        spaces: spaces.flatMap((sp) => {
          const cell = sp[String(t.id)] as { reservationStatus: keyof typeof RESERVATION_STATES; orderFee?: number } | undefined;
          return cell ? [{ spaceId: String(sp.id), groupId: sp.venueSpaceGroupId == null ? null : String(sp.venueSpaceGroupId), name: sp.spaceName, state: RESERVATION_STATES[cell.reservationStatus], fee: cell.orderFee ?? null }] : [];
        }).sort((a, b) => a.name.localeCompare(b.name, "zh-CN")),
      })),
    };
  }

  async listBookings(page = 0, size = 20): Promise<SportsBookingSummary[]> {
    if (!this.identity) throw new AppError("AUTH_CAPABILITY_UNKNOWN", "缺少体育登录身份，无法核对本人订单");
    const d = await this.get<{ content: Booking[] }>("/api/orders/mine", [["page", String(page)], ["size", String(size)]]);
    // The official mine list includes orders where the user is a companion.
    return d.content.filter((i) => String(i.orderRoleId) === String(this.identity!.role) && String(i.orderUserId) === String(this.identity!.userId)).map(booking);
  }

  async getBooking(orderId: RemoteId): Promise<SportsBookingSummary> {
    const id = String(orderId).trim();
    const { orderInfo: o, venueInfoBean: v } = await this.get<{ orderInfo: Pick<Booking, "reservationDate" | "reservationDateDetail" | "orderStatus">; venueInfoBean: Pick<Venue, "campusName" | "venueName" | "siteName"> }>(`/api/orders/${encodeURIComponent(id)}`);
    return booking({ id, campusName: v.campusName, venueName: v.venueName, siteName: v.siteName, reservationDate: o.reservationDate, reservationDateDetail: o.reservationDateDetail ?? null, orderStatus: o.orderStatus });
  }

  finance = (tradeNo: string) => this.get<Record<string, unknown>>("/api/venue/finances/order/detail", [["venueTradeNo", tradeNo]]);

  private async get<T>(path: string, query: readonly SignParam[] = []): Promise<T> {
    const ts = String(Date.now()), sq: SignParam[] = [...query, ["nocache", ts]], url = new URL(`${SPORTS_API_BASE_URL}${path}`);
    for (const [k, v] of sq) url.searchParams.append(k, v);
    const res = await this.fetch(url, { method: "GET", headers: new Headers({ ...sportsHeaders(path, sq, ts), cgAuthorization: this.token }) });
    if (res.status === 401 || res.status === 403) throw authError("AUTH_EXPIRED", "体育场馆登录已失效");
    if (!res.ok) throw new Error(`体育场馆服务返回 HTTP ${res.status}: ${path}`);
    let parsed: { code: number; data: T; message?: string };
    try { parsed = JSON.parse(await res.text()) as typeof parsed; }
    catch (cause) { throw new AppError("REMOTE_SCHEMA_CHANGED", "体育场馆接口未返回 JSON", { cause, details: { path } }); }
    if (parsed.code === 401 || parsed.code === 403) throw authError("AUTH_EXPIRED", "体育场馆登录已失效");
    if (parsed.code !== 200) throw new AppError("REMOTE_UNAVAILABLE", parsed.message ?? `体育场馆接口错误 ${parsed.code}: ${path}`, { details: { remoteCode: parsed.code, path } });
    return parsed.data;
  }
}

const venue = (d: Venue): SportsVenueSiteSummary => ({
  siteId: String(d.id), campus: d.campusName, venue: d.venueName, name: d.siteName,
  sportId: d.sportType == null ? null : String(d.sportType), sport: d.sportName ?? null, openStart: d.openStartDate ?? null, openEnd: d.openEndDate ?? null,
});
const booking = (d: Booking): SportsBookingSummary => ({
  bookingId: String(d.id), tradeNo: d.tradeNo ?? null, campus: d.campusName ?? null, venue: d.venueName ?? null,
  site: d.siteName ?? null, reservationDate: d.reservationDate, reservationDetail: d.reservationDateDetail ?? null, status: BOOKING_STATES[d.orderStatus],
});
async function rawReq(fetch: FetchLike, url: string, init?: RequestInit): Promise<FetchResponse> {
  const res = await fetch(url, init);
  if (res.status === 401 || res.status === 403) throw authError("AUTH_REQUIRED", "统一身份认证或体育场馆会话已失效");
  if (!res.ok) throw new Error(`体育场馆登录返回 HTTP ${res.status}`);
  return res;
}
const authError = (code: "AUTH_REQUIRED" | "AUTH_EXPIRED", msg: string) =>
  new AppError(code, msg, { hint: "运行 njucli auth login sports", authCommand: "njucli auth login sports" });
