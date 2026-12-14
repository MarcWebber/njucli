import { createPayServices } from "../../skills/njucli-pay/scripts/client.js";
import { MarketClient } from "../../skills/njucli-market/scripts/client.js";
import { registerMarketCommands, registerMarketTools } from "../../skills/njucli-market/scripts/commands.js";
import { registerPayCommands, registerPayTools } from "../../skills/njucli-pay/scripts/commands.js";
import { createDormServices } from "../../skills/njucli-dorm/scripts/client.js";
import { registerDormCommands, registerDormTools } from "../../skills/njucli-dorm/scripts/commands.js";
import { createHospitalServices } from "../../skills/njucli-hospital/scripts/hospital.js";
import { registerHospitalCommands, registerHospitalTools } from "../../skills/njucli-hospital/scripts/commands.js";
import { createLibraryRoomServices } from "../../skills/njucli-library-room/scripts/rooms.js";
import { registerLibraryRoomCommands, registerLibraryRoomTools } from "../../skills/njucli-library-room/scripts/commands.js";
import { SelfServiceClient, SELF_SERVICE_BASE, SELF_SERVICE_HEADERS, createSelfServiceServices } from "../../skills/njucli-self-service/scripts/client.js";
import { registerSelfServiceCommands, registerSelfServiceTools } from "../../skills/njucli-self-service/scripts/commands.js";
import type { Command } from "commander";
import { createRuntime } from "./runtime.js";
import { addHelpActions, createProgram, type CommandRuntime } from "../core/command.js";
import { createAccountServices, registerAccountCommands, registerAccountTools } from "../account/commands.js";
import { registerAuthCommands, registerAuthTools } from "../auth/commands.js";
import { registerAuthDriver } from "../auth/capabilities.js";
import { withBrowserSession, type BrowserSession } from "../auth/browser-session.js";
import { EHALL_LOGIN_URL } from "../auth/drivers/sso-browser.js";
import { createAuthServices } from "../auth/service.js";
import { registerUpgradeCommand, registerUpgradeTools } from "../commands/upgrade.js";
import { startMcp, type McpTool } from "../mcp/tools.js";
import { InstitutionClient } from "../../skills/njucli-institution/scripts/client.js";
import { registerInstitutionCommands, registerInstitutionTools } from "../../skills/njucli-institution/scripts/commands.js";
import { boxSessionDriver, createBoxServices } from "../../skills/njucli-box/scripts/client.js";
import { registerBoxCommands, registerBoxTools } from "../../skills/njucli-box/scripts/commands.js";
import { createYouthServices, YouthClient } from "../../skills/njucli-youth/scripts/client.js";
import { registerYouthCommands, registerYouthTools } from "../../skills/njucli-youth/scripts/commands.js";
import { ItxiaClient } from "../../skills/njucli-itxia/scripts/client.js";
import { registerItxiaCommands, registerItxiaTools } from "../../skills/njucli-itxia/scripts/commands.js";
import { createTableServices, TableClient } from "../../skills/njucli-table/scripts/client.js";
import { registerTableCommands, registerTableTools } from "../../skills/njucli-table/scripts/commands.js";
import { createCampusServices, registerCampusCommands, registerCampusTools } from "../../skills/njucli-campus/scripts/commands.js";
import { createEHallServices } from "../../skills/njucli-ehall/scripts/services.js";
import { registerEHallCommands, registerEHallTools } from "../../skills/njucli-ehall/scripts/commands.js";
import { createLibraryServices, opacSessionDriver } from "../../skills/njucli-library/scripts/client.js";
import { registerLibraryCommands, registerLibraryTools } from "../../skills/njucli-library/scripts/commands.js";
import { createMailServices } from "../../skills/njucli-mail/scripts/client.js";
import { registerMailCommands, registerMailTools } from "../../skills/njucli-mail/scripts/commands.js";
import { SoftwareClient } from "../../skills/njucli-software/scripts/client.js";
import { registerSoftwareCommands, registerSoftwareTools } from "../../skills/njucli-software/scripts/commands.js";
import { JobClient } from "../../skills/njucli-job/scripts/client.js";
import { registerJobCommands, registerJobTools } from "../../skills/njucli-job/scripts/commands.js";
import { createSportsServices, exchangeSportsAccessToken } from "../../skills/njucli-sports/scripts/client.js";
import { registerSportsCommands, registerSportsTools } from "../../skills/njucli-sports/scripts/commands.js";
import { createSeServices, seSessionDriver } from "../../skills/njucli-se/scripts/client.js";
import { registerSeCommands, registerSeTools } from "../../skills/njucli-se/scripts/commands.js";
import { createLmsServices, LmsClient } from "../../skills/njucli-lms/scripts/client.js";
import { registerLmsCommands, registerLmsTools } from "../../skills/njucli-lms/scripts/commands.js";
import { createTexServices, texSessionDriver } from "../../skills/njucli-tex/scripts/client.js";
import { registerTexCommands, registerTexTools } from "../../skills/njucli-tex/scripts/commands.js";
import { EHallPortalClient } from "../../skills/njucli-ehall/scripts/client.js";
import { EHallTimetableClient } from "../../skills/njucli-ehall/scripts/timetable-client.js";
import { selectionSessionDriver } from "../../skills/njucli-ehall/scripts/selection-client.js";

function registerSkillAuthDrivers(): void {
  const probe = (fn: (session: BrowserSession) => Promise<boolean>) =>
    (account: Parameters<typeof withBrowserSession>[0]) => withBrowserSession(account, true, fn);
  const restoreEhall = probe(async (session) => {
    const client = new EHallPortalClient(session.request);
    if (await client.hasSession()) return true;
    const response = await session.request(EHALL_LOGIN_URL);
    if (!response.ok) throw new Error(`EHall 登录返回 HTTP ${response.status}`);
    return client.hasSession();
  });
  const restoreTimetable = probe(async (session) => { await new EHallTimetableClient(session.request).currentTerm(); return true; });
  const restoreSports = probe(async (session) => { await exchangeSportsAccessToken(session.request); return true; });
  const restoreLms = probe((session) => new LmsClient(session.request).restoreSession());
  const restoreYouth = probe((session) => new YouthClient(session.request).restoreSession());
  const restoreTable = probe((session) => new TableClient(session.request).restoreSession());
  registerAuthDriver("selection", selectionSessionDriver);
  registerAuthDriver("ehall", { login: restoreEhall, probe: restoreEhall });
  registerAuthDriver("se", seSessionDriver);
  registerAuthDriver("lms", { login: restoreLms, probe: restoreLms });
  registerAuthDriver("tex", texSessionDriver);
  registerAuthDriver("box", boxSessionDriver);
  registerAuthDriver("timetable", { login: restoreTimetable, probe: restoreTimetable });
  registerAuthDriver("sports", { login: restoreSports, probe: restoreSports });
  registerAuthDriver("youth", { login: restoreYouth, probe: restoreYouth });
  registerAuthDriver("table", { login: restoreTable, probe: restoreTable });
  registerAuthDriver("opac", opacSessionDriver);
  registerAuthDriver("self-service", {
    probe: probe((session) => new SelfServiceClient(session.request).hasSession()),
    login: probe(async (session) => {
      const response = await session.request(`${SELF_SERVICE_BASE}/app/login/IDS?${new URLSearchParams({ type: "2", returnUrl: "/mobile/itemList" })}`, { headers: SELF_SERVICE_HEADERS });
      if (!response.ok) throw new Error(`自助服务登录返回 HTTP ${response.status}`);
      return new SelfServiceClient(session.request).hasSession();
    }),
  });
}

export function createCli(runtime: CommandRuntime): Command {
  registerSkillAuthDrivers();
  const context = createRuntime();
  const program = createProgram("njucli").description("南京大学校园服务命令行工具");
  const mcpTools: Array<(tool: McpTool) => void> = [];
  const ehall = createEHallServices(context);
  const library = createLibraryServices(context);
  const sports = createSportsServices(context);
  const youth = createYouthServices(context);

  function mount<T>(
    service: T,
    commands: (program: Command, service: T, runtime: CommandRuntime) => Command,
    tools: (tool: McpTool, service: T) => void,
  ): void {
    commands(program, service, runtime);
    mcpTools.push(tool => tools(tool, service));
  }

  mount(new InstitutionClient(), registerInstitutionCommands, registerInstitutionTools);
  mount(new MarketClient(), registerMarketCommands, registerMarketTools);
  mount(createAccountServices(context), registerAccountCommands, registerAccountTools);
  mount(createAuthServices(context, youth.identity), registerAuthCommands, registerAuthTools);
  mount(createBoxServices(context), registerBoxCommands, registerBoxTools);
  mount(youth, registerYouthCommands, registerYouthTools);
  mount(new ItxiaClient(), registerItxiaCommands, registerItxiaTools);
  mount(createTableServices(context), registerTableCommands, registerTableTools);
  mount(createCampusServices({ ehall, library, sports }), registerCampusCommands, registerCampusTools);
  mount(ehall, registerEHallCommands, registerEHallTools);
  mount(createDormServices(context), registerDormCommands, registerDormTools);
  mount(createHospitalServices(context), registerHospitalCommands, registerHospitalTools);
  mount(createLibraryRoomServices(context), registerLibraryRoomCommands, registerLibraryRoomTools);
  mount(createPayServices(context), registerPayCommands, registerPayTools);
  mount(library, registerLibraryCommands, registerLibraryTools);
  mount(createMailServices(context), registerMailCommands, registerMailTools);
  mount(new SoftwareClient(), registerSoftwareCommands, registerSoftwareTools);
  mount(new JobClient(), registerJobCommands, registerJobTools);
  mount(sports, registerSportsCommands, registerSportsTools);
  mount(createSeServices(context), registerSeCommands, registerSeTools);
  mount(createLmsServices(context), registerLmsCommands, registerLmsTools);
  mount(createTexServices(context), registerTexCommands, registerTexTools);

  mount(createSelfServiceServices(context), registerSelfServiceCommands, registerSelfServiceTools);

  registerUpgradeCommand(program, runtime);
  mcpTools.push(tool => registerUpgradeTools(tool, runtime));
  program.command("mcp").description("启动 MCP stdio 服务")
    .option("--domains <domains>", "仅挂载指定业务域（逗号分隔，如 ehall,box,table）")
    .action(async (o: { domains?: string }) => {
      const domains = o.domains?.split(",").map((d) => d.trim()).filter(Boolean);
      await startMcp("njucli", tool => {
        for (const register of mcpTools) register(tool);
      }, domains?.length ? { domains } : undefined);
    });
  return addHelpActions(program);
}
