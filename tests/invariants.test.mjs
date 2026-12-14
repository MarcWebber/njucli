import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { AccountStore } from "../dist/src/account/store.js";
import { createCli } from "../dist/src/app/production.js";
import { lockAccount } from "../dist/src/auth/account-lock.js";
import { buildSystemdUnit } from "../dist/src/auth/autostart.js";
import { proxyOptions } from "../dist/src/auth/browser-session.js";
import { AUTH_CAPABILITIES, AUTH_DEPENDENCIES, dependsOn } from "../dist/src/auth/capabilities.js";
import { AuthCoordinator } from "../dist/src/auth/coordinator.js";
import { SessionStore } from "../dist/src/auth/session-store.js";
import { campusVpnUrl } from "../dist/src/auth/webvpn.js";
import { createCommandRuntime, exitCodeFor } from "../dist/src/core/command.js";
import { addDays, parseCampusDate, weekRange } from "../dist/src/core/dates.js";
import { saveFile, writeJsonFile } from "../dist/src/core/fs.js";
import { cleanHtml, defined, pickEnum, requiredText } from "../dist/src/core/guards.js";
import { optionalPositiveInteger } from "../dist/src/core/options.js";
import { redact, redactText } from "../dist/src/core/redaction.js";
import { evaluationWriteSchema } from "../dist/skills/njucli-ehall/scripts/evaluation.js";
import { honorDraftSchema } from "../dist/skills/njucli-ehall/scripts/honor.js";
import { classroomQuerySchema } from "../dist/skills/njucli-ehall/scripts/classrooms.js";
import { scholarshipDraftSchema } from "../dist/skills/njucli-ehall/scripts/scholarship.js";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

function makeRng(seed = 20261211) {
  let s = seed >>> 0;
  return {
    next() {
      s = (1664525 * s + 1013904223) >>> 0;
      return s / 0x100000000;
    },
    int(min, max) {
      return Math.floor(this.next() * (max - min + 1)) + min;
    },
    pick(list) {
      return list[Math.floor(this.next() * list.length)];
    },
    token(len = 16) {
      const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-";
      let out = "";
      for (let i = 0; i < len; i++) out += alphabet[Math.floor(this.next() * alphabet.length)];
      return out;
    },
  };
}

test("属性：凭据脱敏完备性、幂等性与边界对象安全性 (220+ 样本)", () => {
  const rng = makeRng(1001);
  for (let i = 0; i < 220; i++) {
    const secret = `${rng.token(12)}_${rng.int(100, 999)}`;
    const samples = [
      `MOD_AUTH_CAS=MOD_AUTH_ST-${secret}`,
      `happyVoyage=${secret}; Path=/`,
      `JSESSIONID=${secret}; HttpOnly`,
      `cgAuthorization: ${secret}`,
      `Authorization: Bearer ${secret}`,
      `Authorization: Basic ${secret}`,
      `password=${secret}&token=${secret}`,
      `https://example.nju.edu.cn/cb?ticket=ST-${secret}&token=${secret}`,
    ];
    for (const raw of samples) {
      const first = redactText(raw);
      const second = redactText(first);
      assert.equal(second, first, `幂等性失败: ${first}`);
      assert.ok(!first.includes(secret), `原敏感串泄漏: ${raw} -> ${first}`);
    }
  }

  const circular = {
    password: "super-secret-password",
    cookie: "MOD_AUTH_CAS=MOD_AUTH_ST-circ-secret-999",
    createdAt: new Date("2026-12-11T00:00:00Z"),
    endpoint: new URL("https://ehall.nju.edu.cn/jsonp?token=secret-url-tok"),
  };
  circular.self = circular;
  const sanitized = redact(circular);
  assert.equal(sanitized.password, "[REDACTED]");
  assert.ok(!String(sanitized.cookie).includes("circ-secret-999"));
  assert.ok(!String(sanitized.endpoint).includes("secret-url-tok"));
  assert.equal(sanitized.createdAt, "2026-12-11T00:00:00.000Z");
  assert.equal(sanitized.self, "[Circular]");
});

test("属性：认证层零反向依赖、DAG 无环、历史 Bug 回归与纯函数不变量", async (t) => {
  const authDir = join(root, "src/auth");
  const authFiles = [];
  const collectTs = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await collectTs(full);
      else if (entry.name.endsWith(".ts")) authFiles.push(full);
    }
  };
  await collectTs(authDir);
  assert.ok(authFiles.length > 0);
  for (const file of authFiles) {
    const content = await readFile(file, "utf8");
    assert.ok(!/from\s+["'][^"']*skills\//.test(content), `${file} 不应反向依赖 skills/`);
  }

  // AUTH_DEPENDENCIES DAG 无环且全部指向已定义能力
  const capSet = new Set(AUTH_CAPABILITIES);
  for (const cap of AUTH_CAPABILITIES) {
    for (const dep of AUTH_DEPENDENCIES[cap]) {
      assert.ok(capSet.has(dep), `未知依赖 ${dep}`);
      assert.ok(dependsOn(cap, dep));
    }
    assert.equal(dependsOn(cap, cap), false, `${cap} 依赖环`);
  }

  // 历史 Bug 回归：sessions.json 中包含已下线能力 epay 时，auth status 不应崩溃
  const dir = await mkdtemp(join(tmpdir(), "njucli-inv-auth-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const account = { name: "default", configDir: dir, browserDataDir: join(dir, "browser") };
  const store = new SessionStore();
  await store.put(account, { capability: "epay", status: "valid" });
  await store.put(account, { capability: "ehall", status: "valid" });
  const coordinator = new AuthCoordinator({
    drivers: { ehall: { login: async () => true, probe: async () => true } },
    sessions: store,
  });
  const statuses = await coordinator.status(account);
  assert.deepEqual(statuses, [{ capability: "ehall", status: "valid" }]);

  // proxyOptions 属性测试 (100 个随机 env)
  const rng = makeRng(2002);
  assert.deepEqual(proxyOptions({}), {});
  assert.deepEqual(proxyOptions({ NJUCLI_PROXY_URL: "   " }), {});
  for (let i = 0; i < 100; i++) {
    const host = `H${rng.token(5).replace(/[_-]/g, "a")}.local`;
    const port = rng.int(1024, 65000);
    const user = `u_${rng.token(5)}`;
    const pass = `p_${rng.token(5)}!`;
    const scheme = rng.pick(["http", "https", "socks5"]);
    const env = { NJUCLI_PROXY_URL: `${scheme}://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}` };
    const parsed = proxyOptions(env);
    const expectedHost = scheme === "socks5" ? host : host.toLowerCase();
    assert.equal(parsed.proxy.server, `${scheme}://${expectedHost}:${port}`);
    assert.equal(parsed.proxy.username, user);
    assert.equal(parsed.proxy.password, pass);
  }

  // campusVpnUrl 代数性质 (100 个 NJU URL + 非 NJU 域名拒绝)
  for (let i = 0; i < 100; i++) {
    const proto = rng.pick(["http", "https"]);
    const sub = rng.pick(["", "ehall.", "a-b.", "sub.opac."]);
    const port = rng.next() < 0.4 ? `:${rng.int(8000, 9090)}` : "";
    const path = `/${rng.token(5)}/${rng.token(4)}?k=${rng.int(1, 99)}#h${i}`;
    const src = `${proto}://${sub}nju.edu.cn${port}${path}`;
    const converted = campusVpnUrl(src);
    assert.equal(converted.protocol, "https:");
    assert.ok(converted.hostname.endsWith(".atrust.nju.edu.cn"));
    assert.equal(converted.pathname, new URL(src).pathname);
    assert.equal(converted.search, new URL(src).search);
    assert.equal(converted.hash, new URL(src).hash);
    if (proto === "https") assert.ok(converted.hostname.endsWith("-s.atrust.nju.edu.cn"));
    if (port) assert.ok(converted.hostname.includes(`-${port.slice(1)}-p`));
  }
  assert.throws(() => campusVpnUrl("https://evil.com/nju.edu.cn"), /INVALID_INPUT|南京大学/);
  assert.throws(() => campusVpnUrl("ftp://box.nju.edu.cn/file"), /INVALID_INPUT|南京大学/);

  // buildSystemdUnit 绝对路径与引用不变量
  const unit = buildSystemdUnit("default", "/usr/local/bin/node", "/home/u/.config/njucli/autostart.mjs");
  assert.match(unit, /ExecStart="\/usr\/local\/bin\/node" "\/home\/u\/\.config\/njucli\/autostart\.mjs"/);

  // exitCodeFor 契约映射
  assert.equal(exitCodeFor("INVALID_INPUT"), 2);
  assert.equal(exitCodeFor("AUTH_REQUIRED"), 3);
  assert.equal(exitCodeFor("AUTH_EXPIRED"), 3);
  assert.equal(exitCodeFor("VPN_REQUIRED"), 3);
  assert.equal(exitCodeFor("USER_ACTION_REQUIRED"), 4);
  assert.equal(exitCodeFor("REMOTE_UNAVAILABLE"), 1);
});

test("属性：日期代数 addDays 双射、单调性与 weekRange 分区划分 (500 样本)", () => {
  const rng = makeRng(3003);
  const validBases = ["2000-02-29", "2024-02-29", "2024-12-31", "2025-01-01", "2026-06-15", "2026-12-31"];
  for (let i = 0; i < 500; i++) {
    const base = rng.pick(validBases);
    const k = rng.int(-400, 400);
    const shifted = addDays(base, k);
    assert.equal(addDays(shifted, -k), base, "addDays 逆操作不满足双射");
    assert.equal(parseCampusDate(shifted), shifted);

    const a = rng.int(-200, 200);
    const b = a + rng.int(1, 50);
    assert.ok(addDays(base, a) < addDays(base, b), "addDays 应严格单调递增");

    const { from, to } = weekRange(shifted);
    assert.equal(addDays(from, 6), to);
    assert.equal(new Date(`${from}T00:00:00.000Z`).getUTCDay(), 1);
    assert.equal(new Date(`${to}T00:00:00.000Z`).getUTCDay(), 0);
    assert.ok(shifted >= from && shifted <= to);
    assert.deepEqual(weekRange(from), { from, to });
    assert.deepEqual(weekRange(to), { from, to });
  }
  for (const bad of ["2025-02-29", "2100-02-29", "2026-04-31", "2026-13-01", "2026-00-10", "not-a-date", "2026/12/11"]) {
    assert.throws(() => parseCampusDate(bad), { code: "INVALID_INPUT" });
  }
});

test("属性：账号隔离、路径遍历拒绝、文件 0600 权限与畸形锁恢复", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "njucli-inv-fs-"));
  t.after(() => rm(base, { recursive: true, force: true }));

  const prevCfg = process.env.XDG_CONFIG_HOME;
  const prevData = process.env.XDG_DATA_HOME;
  process.env.XDG_CONFIG_HOME = join(base, "cfg");
  process.env.XDG_DATA_HOME = join(base, "data");
  t.after(() => {
    if (prevCfg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prevCfg;
    if (prevData === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = prevData;
  });

  const store = new AccountStore();
  for (const invalid of ["", ".", "..", "../escape", "a/b", "-leading", "_leading", "has space", "a".repeat(65)]) {
    await assert.rejects(() => store.add(invalid), { code: "INVALID_INPUT" });
  }
  const acc = await store.add("inv-user_1");
  assert.ok(acc.configDir.startsWith(join(base, "cfg")));

  const secretFile = join(acc.configDir, "secret.json");
  await writeJsonFile(secretFile, { token: "t1" });
  const mode1 = (await stat(secretFile)).mode & 0o777;
  assert.equal(mode1, 0o600);
  const filesAfterWrite = await readdir(acc.configDir);
  assert.ok(!filesAfterWrite.some((n) => n.endsWith(".tmp")));

  const exportFile = join(base, "exported.txt");
  await saveFile(exportFile, "hello");
  assert.equal((await stat(exportFile)).mode & 0o777, 0o600);
  await chmod(exportFile, 0o644);
  await saveFile(exportFile, "updated");
  assert.equal((await stat(exportFile)).mode & 0o777, 0o644);
  assert.equal(await readFile(exportFile, "utf8"), "updated");

  // 历史 Bug 回归：非数字或已退出 PID 的残留锁目录均能安全回收而不调用 process.kill(NaN, 0)
  if (process.platform !== "linux") {
    const lockDir = join(base, "lock-test", "session.lock");
    await mkdir(lockDir, { recursive: true });
    await writeFile(join(lockDir, "NaN-corrupted-owner"), "");
    const release = await lockAccount(join(base, "lock-test"));
    await release();
    assert.deepEqual(await readdir(join(base, "lock-test")), []);
  }
});

test("属性：高风险写操作确认门禁、核心校验函数与 MCP 安全标注", async (t) => {
  // 核心守卫函数属性
  assert.throws(() => optionalPositiveInteger("0", "--page"), { code: "INVALID_INPUT" });
  assert.throws(() => optionalPositiveInteger("-3", "--page"), { code: "INVALID_INPUT" });
  assert.throws(() => optionalPositiveInteger("1.5", "--page"), { code: "INVALID_INPUT" });
  assert.equal(optionalPositiveInteger("42", "--page"), 42);
  assert.throws(() => pickEnum("bad", ["a", "b"], "种类"), { code: "INVALID_INPUT" });
  assert.equal(pickEnum("a", ["a", "b"], "种类"), "a");
  assert.throws(() => requiredText("   ", "字段"), { code: "INVALID_INPUT" });
  assert.equal(cleanHtml("<p>Hello&nbsp;&amp; <b>World</b></p>"), "Hello & World");
  assert.deepEqual(defined({ a: 1, b: undefined, c: "x" }), { a: 1, c: "x" });

  // Schema 不变量
  assert.equal(scholarshipDraftSchema.safeParse({ awardId: "A1" }).success, false);
  assert.equal(scholarshipDraftSchema.safeParse({ applicationId: "APP1" }).success, false);
  assert.equal(scholarshipDraftSchema.safeParse({ applicationId: "APP1", reason: "ok" }).success, true);
  assert.equal(honorDraftSchema.safeParse({ honorId: "H1" }).success, false);
  assert.equal(honorDraftSchema.safeParse({ applicationId: "A1", honorId: "H1", reason: "ok" }).success, false);
  assert.equal(honorDraftSchema.safeParse({ honorId: "H1", reason: "ok" }).success, true);
  assert.equal(evaluationWriteSchema.safeParse({ classId: "B1", teacherId: "T1", extraField: 1 }).success, false);
  assert.equal(classroomQuerySchema.safeParse({ campus: "1", period: "8-5" }).success, false);
  assert.equal(classroomQuerySchema.safeParse({ campus: "1", period: "5-8" }).success, true);

  // 实机 CLI 命令树与 MCP 工具安全门禁检查
  const program = createCli(createCommandRuntime());
  assert.ok(program.commands.length >= 20);
  const envDir = await mkdtemp(join(tmpdir(), "njucli-inv-mcp-"));
  t.after(() => rm(envDir, { recursive: true, force: true }));
  const env = { ...process.env, XDG_CONFIG_HOME: envDir, XDG_DATA_HOME: envDir };
  delete env.NJUCLI_ACCOUNT;

  const client = new Client({ name: "njucli-inv-check", version: "1.0.0" });
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, "dist/src/cli.js"), "mcp"], cwd: root, env, stderr: "pipe" });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.ok(tools.length <= 40, `期望聚合后 MCP 工具数 <= 40，实际 ${tools.length}`);
    assert.ok(Buffer.byteLength(JSON.stringify(tools), "utf8") < 45000, "聚合后 MCP Schema 体积应小于 45KB");
    for (const tool of tools) {
      if (tool.name.endsWith("_read") || tool.name === "njucli_help") {
        assert.equal(tool.annotations.readOnlyHint, true);
        assert.equal(tool.annotations.destructiveHint, false);
      } else if (tool.name.endsWith("_write")) {
        assert.equal(tool.annotations.readOnlyHint, false);
      }
    }
    const getHelp = async (action) => JSON.parse((await client.callTool({ name: "njucli_help", arguments: { action } })).content[0].text).data;
    for (const writeAction of [
      "ehall_scholarship_submit", "ehall_scholarship_withdraw", "ehall_scholarship_delete",
      "ehall_honor_submit", "ehall_honor_withdraw", "ehall_honor_delete",
      "ehall_eval_submit", "ehall_trip_withdraw",
      "table_row_delete", "table_column_delete", "table_sheet_delete", "table_view_delete",
    ]) {
      const meta = await getHelp(writeAction);
      assert.equal(meta.annotations.readOnlyHint, false);
      assert.equal(meta.annotations.destructiveHint, true);
      assert.equal(meta.inputSchema.properties.confirmed.default, false);
    }
    for (const partialAction of ["ehall_profile_update", "ehall_honor_save"]) {
      const meta = await getHelp(partialAction);
      assert.equal(meta.annotations.readOnlyHint, false);
      assert.equal(meta.annotations.destructiveHint, true);
    }
    const itxiaCancel = await getHelp("itxia_cancel");
    assert.equal(itxiaCancel.tool, "itxia_write");
    assert.equal(itxiaCancel.annotations.readOnlyHint, false);
    assert.equal(itxiaCancel.annotations.destructiveHint, true);
    assert.equal(itxiaCancel.inputSchema.properties.yes.const, true);
  } finally {
    await client.close();
  }
});
