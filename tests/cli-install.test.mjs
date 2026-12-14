import { createCli } from "../dist/src/app/production.js";
import { createCommandRuntime } from "../dist/src/core/command.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const execute = promisify(execFile);

test("统一安装：njucli、全局套件、目录、模板与 MCP", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "njucli-install-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const prefix = join(directory, "install");
  const env = {
    ...process.env,
    CODEX_HOME: join(directory, "codex"),
    XDG_CONFIG_HOME: join(directory, "config"),
    XDG_DATA_HOME: join(directory, "data"),
    PATH: `${join(prefix, "bin")}${delimiter}${process.env.PATH}`,
  };
  delete env.NJUCLI_ACCOUNT;
  delete env.NJUCLI_SKILLS_DIR;
  const names = (await readdir(join(root, "skills"))).filter((name) => name.startsWith("njucli-"));
  const packed = JSON.parse((await execute("npm", ["pack", "--ignore-scripts", "--pack-destination", directory, "--json"], { cwd: root })).stdout)[0];
  assert.equal(packed.files.filter((file) => file.path.endsWith("package.json")).length, 1);
  assert.deepEqual(packed.files.filter((file) => file.path.endsWith("/SKILL.md")).map((file) => file.path).sort(), names.map((name) => `skills/${name}/SKILL.md`).sort());
  assert.ok(packed.files.every((file) => !file.path.startsWith("skills/") || !file.path.includes("/scripts/")));
  await execute("npm", ["install", "--global", "--prefix", prefix, "--foreground-scripts", "--no-audit", "--no-fund", join(directory, packed.filename)], { cwd: directory, env });
  const run = async (args) => (await execute("njucli", args, { cwd: directory, env })).stdout;
  assert.match(await run(["--help"]), /Usage: njucli/);
  const submitHelp = await run(["ehall", "scholarship", "submit", "--help"]);
  assert.match(submitHelp, /--yes/);
  assert.match(submitHelp, /--dry-run/);
  await assert.rejects(run(["ehall", "scholarship", "submit", " ", "--yes", "--format", "json"]), error => {
    assert.equal(JSON.parse(error.stdout).error.code, "INVALID_INPUT");
    return true;
  });
  for (const args of [["posts", "--pages", "0"], ["search", " "], ["show", "invalid-id"]]) {
    await assert.rejects(run(["market", ...args, "--format", "json"]), error => {
      assert.equal(error.code, 2);
      assert.equal(JSON.parse(error.stdout).error.code, "INVALID_INPUT");
      return true;
    });
  }
  const skillsRoot = join(env.CODEX_HOME, "skills");
  assert.deepEqual(await readdir(skillsRoot), ["njucli"]);
  assert.deepEqual((await readdir(join(skillsRoot, "njucli"))).sort(), names.sort());
  for (const name of names) {
    const domain = name.slice("njucli-".length);
    assert.match(await run([domain, "--help"]), new RegExp(`Usage: njucli ${domain}`));
    const installed = join(prefix, "lib/node_modules/njucli/skills", name);
    assert.equal(await realpath(join(skillsRoot, "njucli", name)), await realpath(installed));
    assert.equal(await readFile(join(installed, "SKILL.md"), "utf8"), await readFile(join(root, "skills", name, "SKILL.md"), "utf8"));
  }

  const sources = JSON.parse(await run(["campus", "sources", "--format", "json"]));
  assert.equal(sources.ok, true);
  const institutions = JSON.parse(await run(["institution", "list", "--format", "json"]));
  assert.ok(institutions.data.items.length > 0);
  const preset = join(directory, "gradebook.json");
  assert.equal(JSON.parse(await run(["table", "preset", "gradebook", "--output", preset, "--format", "json"])).ok, true);
  assert.deepEqual(JSON.parse(await readFile(preset, "utf8")), JSON.parse(await readFile(join(root, "skills/njucli-table/templates/gradebook.json"), "utf8")));

  const client = new Client({ name: "njucli-install-check", version: "1.0.0" });
  const transport = new StdioClientTransport({ command: "njucli", args: ["mcp"], cwd: directory, env, stderr: "pipe" });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.equal(new Set(tools.map((tool) => tool.name)).size, tools.length);
    assert.ok(tools.length <= 40, `期望聚合后 MCP 工具数 <= 40，实际 ${tools.length}`);
    for (const tool of tools) {
      if (tool.name.endsWith("_read") || tool.name === "njucli_help") {
        assert.equal(tool.annotations.readOnlyHint, true);
        assert.equal(tool.annotations.destructiveHint, false);
      } else if (tool.name.endsWith("_write")) {
        assert.equal(tool.annotations.readOnlyHint, false);
      }
    }
    const submitHelp = JSON.parse((await client.callTool({ name: "njucli_help", arguments: { domain: "ehall", action: "scholarship_submit" } })).content[0].text).data;
    assert.equal(submitHelp.tool, "ehall_write");
    assert.equal(submitHelp.annotations.readOnlyHint, false);
    assert.equal(submitHelp.annotations.idempotentHint, false);
    assert.equal(submitHelp.inputSchema.properties.confirmed.default, false);
    const invalidSubmit = await client.callTool({ name: "ehall_write", arguments: { action: "scholarship_submit", params: { applicationId: " " } } });
    assert.equal(invalidSubmit.isError, true);
    const domainsHelp = JSON.parse((await client.callTool({ name: "njucli_help", arguments: {} })).content[0].text).data;
    const legacyNames = new Set();
    for (const d of domainsHelp) {
      const detail = JSON.parse((await client.callTool({ name: "njucli_help", arguments: { domain: d.domain } })).content[0].text).data;
      for (const a of [...detail.readActions, ...detail.writeActions]) legacyNames.add(a.legacyName);
    }
    const namesByCommand = { ehall_scholarship_list: "ehall_scholarships", ehall_scholarship_show: "ehall_scholarship" };
    const checkCommands = (program, path = []) => {
      for (const command of program.commands) {
        if (command._hidden || command.name() === "mcp") continue;
        const current = [...path, command.name()];
        if (command.commands.length) checkCommands(command, current);
        else {
          const name = current.join("_").replaceAll("-", "_");
          assert.ok(legacyNames.has(namesByCommand[name] ?? name), `MCP missing: ${current.join(" ")}`);
        }
      }
    };
    checkCommands(createCli(createCommandRuntime()));
    for (const name of names.filter((name) => name !== "njucli-auth")) {
      const domain = name.startsWith("njucli-library-") ? "library" : name.slice("njucli-".length).replaceAll("-", "_");
      assert.ok(tools.some((tool) => tool.name === `${domain}_read` || tool.name === `${domain}_write`), name);
    }
    const result = await client.callTool({ name: "institution_read", arguments: { action: "list" } });
    assert.equal(result.isError, undefined);
    assert.deepEqual(JSON.parse(result.content[0].text), institutions);

    const filteredClient = new Client({ name: "njucli-filter-check", version: "1.0.0" });
    const filteredTransport = new StdioClientTransport({ command: "njucli", args: ["mcp", "--domains", "ehall,table"], cwd: directory, env, stderr: "pipe" });
    try {
      await filteredClient.connect(filteredTransport);
      const filtered = (await filteredClient.listTools()).tools.map((t) => t.name).sort();
      assert.deepEqual(filtered, ["ehall_read", "ehall_write", "njucli_help", "table_read", "table_write"]);
    } finally {
      await filteredClient.close();
    }
    t.diagnostic(`1 个全局套件中的 ${names.length} 个独立 Skill、${tools.length} 个聚合 MCP 工具（覆盖 ${legacyNames.size} 项操作）通过实际安装验证`);
  } finally {
    await client.close();
  }
});
