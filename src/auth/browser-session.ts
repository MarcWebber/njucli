import { dirname, join } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";

import type {
  APIRequestContext,
  APIResponse,
  BrowserContext,
  Page,
} from "playwright-core";

import type { AccountRecord } from "../account/types.js";
import { AppError } from "../core/errors.js";
import type { AuthCredentials } from "./types.js";
import { readJsonFile, writeJsonFile } from "../core/fs.js";
import type { FetchLike, FetchResponse } from "../core/types.js";
import { dragLoginSlider } from "./slider.js";
import { lockAccount } from "./account-lock.js";

const browserScope = new AsyncLocalStorage<{
  directory: string;
  session: BrowserSession;
}>();

const CAS_HOSTS = ["authserver.nju.edu.cn", "authserver-nju-edu-cn-s.atrust.nju.edu.cn"];

const loadPlaywright = () => import("playwright-core");

export function proxyOptions(env = process.env) {
  const value = env.NJUCLI_PROXY_URL?.trim();
  if (!value) return {};
  const url = new URL(value);
  return {
    proxy: {
      server: `${url.protocol}//${url.host}`,
      ...(url.username || url.password ? {
        username: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
      } : {}),
    },
  };
}

export async function withBrowserSession<T>(
  account: AccountRecord,
  headless: boolean,
  operation: (session: BrowserSession) => Promise<T>,
): Promise<T> {
  const current = browserScope.getStore();
  if (current?.directory === account.browserDataDir) {
    return operation(current.session);
  }
  const unlock = await lockAccount(account.configDir);
  try {
    const session = await openBrowserSession(account, headless);
    try {
      return await browserScope.run(
        { directory: account.browserDataDir, session },
        () => operation(session),
      );
    } finally {
      await session.close();
    }
  } finally {
    await unlock();
  }
}

async function openBrowserSession(account: AccountRecord, headless: boolean): Promise<BrowserSession> {
  const cookiePath = join(account.configDir, "session-cookies.json");
  const cookies = await readJsonFile<Awaited<ReturnType<BrowserContext["cookies"]>>>(cookiePath) ?? [];
  const { request } = await loadPlaywright();
  const context = await request.newContext({ ...proxyOptions(), storageState: { cookies, origins: [] } });
  return new BrowserSession(context, cookiePath, { headless });
}

export class BrowserSession {
  private browserHeadless = false;
  constructor(
    private context: BrowserContext | APIRequestContext,
    private readonly cookiePath: string,
    private readonly browser?: { headless: boolean },
  ) {}

  readonly request: FetchLike = async (input, init = {}) => {
    const options: NonNullable<
      Parameters<BrowserContext["request"]["fetch"]>[1]
    > = {
      failOnStatusCode: false,
    };
    if (init.method !== undefined) options.method = init.method;
    if (init.headers !== undefined) {
      const headers: Record<string, string> = {};
      new Headers(init.headers).forEach((value, name) => { headers[name] = value; });
      options.headers = headers;
    }
    if (init.body instanceof FormData) {
      const multipart: NonNullable<typeof options.multipart> = {};
      const fields: Array<[string, FormDataEntryValue]> = [];
      init.body.forEach((value, name) => fields.push([name, value]));
      for (const [name, value] of fields) {
        multipart[name] = typeof value === "string" ? value : {
          name: value.name,
          mimeType: value.type || "application/octet-stream",
          buffer: Buffer.from(await value.arrayBuffer()),
        };
      }
      options.multipart = multipart;
    } else if (init.body !== undefined && init.body !== null) {
      options.data = init.body instanceof Uint8Array ? Buffer.from(init.body) : init.body as string;
    }
    if (init.redirect === "manual") options.maxRedirects = 0;

    const context = "pages" in this.context ? this.context.request : this.context;
    const response = await context.fetch(input.toString(), options);
    return playwrightResponse(response);
  };

  async page(headless = this.browser?.headless ?? false): Promise<Page> {
    if ("pages" in this.context && this.browser && this.browserHeadless !== headless) {
      const cookies = await this.context.cookies();
      await this.context.close();
      const { request } = await loadPlaywright();
      this.context = await request.newContext({ ...proxyOptions(), storageState: { cookies, origins: [] } });
    }
    if (!("pages" in this.context)) {
      const previous = this.context;
      const { cookies } = await previous.storageState();
      const executablePath = process.env.NJUCLI_BROWSER_EXECUTABLE;
      const { chromium } = await loadPlaywright();
      // Cookies are persisted separately; Chromium's profile locks must stay local to this process.
      const context = await chromium.launchPersistentContext("", {
        ...proxyOptions(),
        headless, ...(executablePath ? { executablePath } : { channel: "chrome" }),
      });
      try {
        // The current HTTP session is authoritative, including logout and account changes.
        await context.clearCookies();
        await context.addCookies(cookies);
      } catch (error) {
        await context.close();
        throw error;
      }
      this.context = context;
      this.browserHeadless = headless;
      await previous.dispose();
    }
    return this.context.pages()[0] ?? this.context.newPage();
  }

  async cookie(url: string, name: string): Promise<string | undefined> {
    return (await this.matchingCookies(url)).find((cookie) => cookie.name === name)?.value;
  }

  async cookieHeader(url: string): Promise<string> {
    return (await this.matchingCookies(url)).map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
  }

  private async matchingCookies(url: string): Promise<Array<{ name: string; value: string }>> {
    if ("pages" in this.context) return this.context.cookies(url);
    const target = new URL(url);
    const { cookies } = await this.context.storageState();
    const now = Date.now() / 1000;
    return cookies.filter((cookie) => {
      const domain = cookie.domain.replace(/^\./, "");
      return (target.hostname === domain || (cookie.domain.startsWith(".") && target.hostname.endsWith(`.${domain}`)))
        && (target.pathname === cookie.path || target.pathname.startsWith(cookie.path.endsWith("/") ? cookie.path : `${cookie.path}/`))
        && (!cookie.secure || target.protocol === "https:")
        && (cookie.expires === -1 || cookie.expires > now);
    });
  }

  async login(url: string, isAuthenticated: (url: URL) => boolean): Promise<void> {
    const credentials = await readJsonFile<AuthCredentials>(join(dirname(this.cookiePath), "auth.json"));
    const page = "pages" in this.context
      ? this.context.pages()[0] ?? await this.context.newPage()
      : await this.page(Boolean(credentials));
    try {
      await page.goto(url, { waitUntil: "domcontentloaded" });
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("net::ERR_ABORTED")) throw error;
    }
    try {
      await this.completeLogin(isAuthenticated);
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw credentials
          ? new AppError("AUTH_RESTORE_FAILED", "学校登录恢复超时，请检查网络或更新已保存的统一认证凭据")
          : new AppError("USER_ACTION_REQUIRED", "学校登录尚未完成，请在官方页面完成验证");
      }
      throw error;
    }
  }

  async completeLogin(isAuthenticated: (url: URL) => boolean, timeout = 180_000): Promise<void> {
    const page = "pages" in this.context
      ? this.context.pages()[0] ?? await this.context.newPage()
      : await this.page();
    const url = new URL(page.url());
    if (isAuthenticated(url)) return;
    const credentials = await readJsonFile<AuthCredentials>(join(dirname(this.cookiePath), "auth.json"));
    if (credentials && CAS_HOSTS.includes(url.hostname) && url.pathname === "/authserver/login") {
      await page.locator("#userNameLogin_a").click();
      const form = page.locator("#pwdFromId:visible");
      await form.locator('input[name="username"]').fill(credentials.username);
      await form.locator('#password').fill(credentials.password);
      await form.locator("#login_submit").click();
      for (let attempt = 0; attempt < 3; attempt++) {
        const result = await loginResult(page, true);
        if (result !== "slider") break;
        const image = await page.locator("#slider-img1").getAttribute("src");
        if (await dragLoginSlider(page)) {
          await loginResult(page, false);
          break;
        }
        if (attempt === 2) throw new AppError("AUTH_CHALLENGE_FAILED", "学校滑块验证未通过，已自动尝试三张验证图");
        await page.waitForFunction((previous) => {
          const image = document.querySelector<HTMLImageElement>("#slider-img1");
          return image?.getAttribute("src") !== previous
            && !document.querySelector("#sliderDiv .sliderContainer_fail");
        }, image, { timeout: 10_000 });
      }
      await page.waitForURL(isAuthenticated, { timeout: 30_000, waitUntil: "commit" });
      return;
    }
    await page.waitForURL(isAuthenticated, { timeout, waitUntil: "commit" });
  }

  async clearCookies(): Promise<void> {
    if ("pages" in this.context) await this.context.clearCookies();
    else {
      await this.context.dispose();
      const { request } = await loadPlaywright();
      this.context = await request.newContext(proxyOptions());
    }
  }

  async close(): Promise<void> {
    try {
      const cookies = "pages" in this.context ? await this.context.cookies() : (await this.context.storageState()).cookies;
      await writeJsonFile(this.cookiePath, cookies);
    } finally {
      if ("pages" in this.context) await this.context.close();
      else await this.context.dispose();
    }
  }
}

async function loginResult(page: Page, slider: boolean): Promise<string> {
  const handle = await page.waitForFunction(({ allowSlider, casHosts }) => {
    if (!casHosts.includes(location.hostname) || location.pathname !== "/authserver/login") return "redirect";
    const message = document.querySelector("#pwdFromId #showErrorTip")?.textContent?.trim();
    if (message) return message;
    const knob = document.querySelector<HTMLElement>("#sliderDiv .slider");
    if (allowSlider && knob?.offsetParent) return "slider";
    return false;
  }, { allowSlider: slider, casHosts: CAS_HOSTS }, { timeout: 30_000 });
  const result = await handle.jsonValue() as string;
  await handle.dispose();
  if (result !== "slider" && result !== "redirect") throw new AppError("AUTH_REJECTED", `学校拒绝登录：${result}`);
  return result;
}

function playwrightResponse(response: APIResponse): FetchResponse {
  return {
    ok: response.ok(),
    status: response.status(),
    url: response.url(),
    headers: new Headers(Object.entries(response.headers()).filter(([name]) => name.toLowerCase() !== "set-cookie")),
    text: () => response.text(),
    arrayBuffer: async () => Uint8Array.from(await response.body()).buffer,
  };
}
