import { load } from "cheerio";
import type { FetchLike } from "../../../src/core/types.js";
import { AppError } from "../../../src/core/errors.js";

const BASE = "https://ggtypt.nju.edu.cn";

export async function fitnessResults(fetch: FetchLike) {
  const page = async (url: string) => {
    const response = await fetch(url);
    if (new URL(response.url).hostname === "authserver.nju.edu.cn")
      throw new AppError("AUTH_REQUIRED", "请完成校园登录", { authCommand: "njucli auth login" });
    if (!response.ok) throw new Error(`体测系统返回 HTTP ${response.status}`);
    return response.text();
  };

  await page(`${BASE}/ggtypt/home`);
  const login = await page(`${BASE}/pft/loginto`);
  // 体育平台通过页面中的一次性跳转地址建立体测子系统会话。
  const entry = login.match(/window\.location\.href\s*=\s*'(https:\/\/ggtypt\.nju\.edu\.cn\/pft\/loginto\?ret=[^']+)'/)?.[1];
  if (!entry) throw new AppError("AUTH_REQUIRED", "请在公共体育平台完成登录", { authCommand: "njucli auth login" });
  await page(entry);

  const url = `${BASE}/pft/myresult`;
  const $ = load(await page(url));
  const table = $("#dataTables-main");
  if (!table.length) throw new AppError("REMOTE_SCHEMA_CHANGED", "请核对官网体测成绩表格");
  const columns = table.find("thead th").map((_, cell) => $(cell).text().trim()).get();
  const items = table.find("tbody tr").toArray().map((row) => {
    const cells = $(row).children("td").map((_, cell) => $(cell).text().trim()).get();
    return Object.fromEntries(columns.map((column, index) => [column, cells[index]!]));
  });
  return { url, items };
}
