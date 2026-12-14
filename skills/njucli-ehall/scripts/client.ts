import { AppError } from "../../../src/core/errors.js";
import type { FetchLike } from "../../../src/core/types.js";
import { ehallJson, field, type Row } from "./emap.js";

export const EHALL_TASK_KINDS = ["todo", "done", "started"] as const;
export type EHallTaskKind = typeof EHALL_TASK_KINDS[number];
export const EHALL_APPLICATION_STATES = ["active", "completed", "cancelled"] as const;
export type EHallApplicationState = typeof EHALL_APPLICATION_STATES[number];

const PORTAL = "https://ehall.nju.edu.cn/", TASK_CENTER = "https://ehall.nju.edu.cn/taskcenterapp/";
const TASK_ACTIONS: Record<EHallTaskKind, { flag: string; action: string }> = {
  todo: { flag: "1", action: "queryTodoTask" }, done: { flag: "2", action: "queryDoneTask" }, started: { flag: "3", action: "queryProcessTrack" },
};
const APPLICATION_STATES: Record<EHallApplicationState, string> = { active: "1", completed: "2", cancelled: "3" };

export class EHallPortalClient {
  constructor(private readonly fetch: FetchLike) {}

  hasSession = async () => (await this.json<{ hasLogin: boolean }>(new URL("jsonp/userInfo.json", PORTAL))).hasLogin;

  async services(query = "") {
    const kw = query.trim(), url = new URL(kw ? "jsonp/ywtb/searchAppAndService" : "jsonp/ywtb/onlineYwtbApps", PORTAL);
    if (kw) url.search = new URLSearchParams({ searchKey: kw }).toString();
    const v = await this.json<{ result: string; data: Row[] | { appList: Row[] } }>(url);
    if (v.result !== "success") throw new Error(`EHall 服务目录请求失败：${v.result}`);
    return (Array.isArray(v.data) ? v.data : v.data.appList).map((r) => {
      const appId = req(r, "appId");
      return { appId, name: req(r, "appName"), available: [true, 1, "1", "true"].includes(r.hasPermission as string | number | boolean), url: serviceLink(appId).url };
    });
  }

  async tasks(kind: EHallTaskKind, page = 1, pageSize = 20) {
    const { flag, action } = TASK_ACTIONS[kind];
    const v = await this.post<{ datas: Record<string, { taskData: Row[]; taskDataTotal: number }> }>(
      new URL("sys/taskCenter/taskNew/getTaskRestful.do", TASK_CENTER), { flag, sourceWid: "", pageNumber: page, pageSize });
    const b = v.datas[action]!;
    return {
      kind, page, total: Number(b.taskDataTotal),
      items: b.taskData.map((r) => ({
        subject: req(r, "subject"), count: r.todoCount == null || r.todoCount === "" ? null : Number(r.todoCount),
        priority: r.priority == null || r.priority === "" ? null : (r.priority === 1 || r.priority === "1" ? "特急" : r.priority === 2 || r.priority === "2" ? "紧急" : "一般"),
        status: field(r, "processStatus"), node: field(r, "node_name"), author: field(r, "author"), time: field(r, kind === "done" ? "endTime" : "createTime"),
      })),
    };
  }

  async applications(state: EHallApplicationState, page = 1, pageSize = 20) {
    const v = await this.post<{ datas: { rows: Row[]; totalSize: number } }>(
      new URL("sys/taskCenter/taskNew/queryProcessTrack.do", TASK_CENTER),
      { userId: Date.now(), state: APPLICATION_STATES[state], searchKeyword: "", pageNumber: page, pageSize });
    return {
      state, page, total: Number(v.datas.totalSize),
      items: v.datas.rows.map((r) => ({ subject: req(r, "subject"), node: field(r, "nodeName"), startedAt: field(r, "startTime") })),
    };
  }

  private post = <T>(url: URL, body: object) => this.json<T>(url, {
    method: "POST", headers: { "content-type": "application/json", "x-requested-with": "XMLHttpRequest" }, body: JSON.stringify(body),
  });
  private json = <T>(url: URL, init?: RequestInit) => ehallJson<T>(this.fetch, url, init, "EHall");
}

function req(row: Row, key: string): string {
  const v = field(row, key);
  if (v === null) throw new AppError("REMOTE_SCHEMA_CHANGED", `EHall 接口结构已变化：${key}`);
  return v;
}

export function serviceLink(appIdInput: string) {
  const appId = appIdInput.trim();
  return { appId, url: new URL(`/appShow?${new URLSearchParams({ appId })}`, PORTAL).toString() };
}
