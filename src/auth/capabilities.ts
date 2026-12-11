import type { AccountRecord } from "../account/types.js";
import { withBrowserSession } from "./browser-session.js";
import { ssoSessionDriver } from "./drivers/sso-browser.js";
import type { AuthCapability, AuthSessionDriver } from "./types.js";

const VPN_TEST_URL = "https://www-nju-edu-cn-s.atrust.nju.edu.cn/";

const probeVpn = (account: AccountRecord): Promise<boolean> => withBrowserSession(account, true, async (session) => {
  const response = await session.request(VPN_TEST_URL);
  return response.ok && new URL(response.url).hostname === new URL(VPN_TEST_URL).hostname;
});

async function interactiveVpnLogin(account: AccountRecord): Promise<boolean> {
  return withBrowserSession(account, false, async (session) => {
    const successHost = new URL(VPN_TEST_URL).hostname;
    const response = await session.request(VPN_TEST_URL);
    if (!response.ok) throw new Error(`WebVPN 登录恢复返回 HTTP ${response.status}`);
    if (new URL(response.url).hostname === successHost) return true;
    await session.login(VPN_TEST_URL, (url) => url.hostname === successHost);
    return true;
  });
}

export const AUTH_DEPENDENCIES = {
  sso: [],
  selection: [],
  vpn: ["sso"],
  ehall: ["sso"],
  se: ["sso"],
  lms: ["sso"],
  tex: ["sso"],
  box: [],
  timetable: ["ehall"],
  sports: ["sso"],
  youth: ["sso"],
  table: ["sso"],
  opac: ["sso"],
  "self-service": ["sso"],
} as const satisfies Record<string, readonly string[]>;

export const AUTH_CAPABILITIES = Object.keys(AUTH_DEPENDENCIES) as readonly AuthCapability[];

export function dependsOn(capability: AuthCapability, ancestor: AuthCapability): boolean {
  return (AUTH_DEPENDENCIES[capability] as readonly AuthCapability[]).some(
    (parent) => parent === ancestor || dependsOn(parent, ancestor),
  );
}

export const authDrivers: Partial<Record<AuthCapability, AuthSessionDriver>> = {
  sso: ssoSessionDriver,
  vpn: { login: interactiveVpnLogin, probe: probeVpn },
};

export function registerAuthDriver(capability: AuthCapability, driver: AuthSessionDriver): void {
  authDrivers[capability] = driver;
}
