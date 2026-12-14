import type { Command } from "commander";
import { z } from "zod";
import { handle, type CommandRuntime } from "../../../src/core/command.js";
import { readJsonFile } from "../../../src/core/fs.js";
import { pickEnum } from "../../../src/core/guards.js";
import { optionalPositiveInteger } from "../../../src/core/options.js";
import type { McpTool } from "../../../src/mcp/tools.js";
import {
  LIBRARY_SEARCH_FIELDS, libraryPhone, libraryPhoneCode, libraryRequestInput,
  type LibraryBookDetail, type LibraryHolding, type LibraryLoan, type LibrarySearchPage, type LibraryServices,
} from "./client.js";

const NONE = "无";
const json = (data: unknown) => ({ data, text: JSON.stringify(data, null, 2) });

export function registerLibraryCommands(program: Command, s: LibraryServices, runtime: CommandRuntime): Command {
  const library = program.command("library").description("图书馆检索、借阅、预约与跨校区委托");
  const h = (cmd: Command, fn: (...a: any[]) => Promise<{ data: unknown; text: string }>) => handle(cmd, runtime, fn);
  const { withPublic, withReader } = s;

  h(library.command("search <query>").description("检索馆藏").option("--field <field>", `检索字段：${LIBRARY_SEARCH_FIELDS.join("、")}`)
    .option("--page <page>", "页码").option("--page-size <size>", "每页条数"),
    async (query: string, o: { field?: string; page?: string; pageSize?: string }) => {
      const f = o.field === undefined ? undefined : pickEnum(o.field, LIBRARY_SEARCH_FIELDS, "图书检索字段");
      const data: LibrarySearchPage = await withPublic((c) => c.search(query, f, optionalPositiveInteger(o.page, "--page"), optionalPositiveInteger(o.pageSize, "--page-size")));
      return { data, text: data.items.length ? data.items.map((b) => `${b.title}\t${b.author ?? "作者不详"}\t可借 ${b.availableCopies}/${b.totalCopies}\t${b.bookId}`).join("\n") : NONE };
    });
  h(library.command("book <book-id>").description("读取图书详情"), async (id: string) => {
    const b: LibraryBookDetail = await withPublic((c) => c.book(id));
    return { data: b, text: [b.title, `作者：${b.author ?? "未知"}`, `索书号：${b.callNumbers.join("、") || "未知"}`, `馆藏：可借 ${b.availableCopies}/${b.totalCopies}`].join("\n") };
  });
  h(library.command("holdings <book-id>").description("查询馆藏位置与可借状态"), async (id: string) => {
    const hs: LibraryHolding[] = await withPublic((c) => c.holdings(id));
    return { data: hs, text: hs.length ? hs.map((i) => `${[i.library, i.location, i.shelfMark].filter(Boolean).join(" / ")}\t${i.callNumber}\t${i.status}`).join("\n") : NONE };
  });
  h(library.command("loans").description("查询我的借阅").option("--page <page>", "页码").option("--page-size <size>", "每页条数"),
    async (o: { page?: string; pageSize?: string }) => {
      const loans: LibraryLoan[] = await s.loans(optionalPositiveInteger(o.page, "--page"), optionalPositiveInteger(o.pageSize, "--page-size"));
      return { data: loans, text: loans.length ? loans.map((l) => `${l.title}\t${l.dueOn}\t${l.overdue ? "逾期" : "借阅中"}\t${l.loanId}`).join("\n") : NONE };
    });
  h(library.command("contacts").description("查询图书馆联系信息及官方验证状态"), async () => json(await withReader((c) => c.contacts())));
  h(library.command("phone-code").description("向本人指定手机号发送一次官方图书馆验证码").requiredOption("--phone <number>", "本人手机号，可使用 profile.phone"),
    async (o: { phone: string }) => json(await withReader((c) => c.sendPhoneCode(libraryPhone.parse(o.phone)))));
  h(library.command("phone-verify").description("回填用户提供的本次验证码并回读官方手机号验证状态").requiredOption("--phone <number>", "本次接收验证码的手机号").requiredOption("--code <code>", "用户提供的当前短信验证码"),
    async (o: { phone: string; code: string }) => json(await withReader((c) => c.verifyPhone(libraryPhone.parse(o.phone), libraryPhoneCode.parse(o.code)))));
  h(library.command("email-verification").description("向本人邮箱发送一次图书馆联系方式验证链接").requiredOption("--email <address>", "本人邮箱，可使用 profile.email"),
    async (o: { email: string }) => json(await withReader((c) => c.sendEmailVerification(z.email().parse(o.email)))));
  h(library.command("renew <loan-id>").description("续借一本本人在借图书并回读应还日期"), async (id: string) => json(await withReader((c) => c.renew(id))));
  h(library.command("request-options <book-id>").description("读取可申请馆藏、本人申请资格及联系方式"), async (id: string) => json(await withReader((c) => c.requestOptions(id))));
  h(library.command("pickup-locations <book-id> <call-no>").description("读取图书预约与委托的取书地点及分卷"), async (id: string, callNo: string) => json(await withReader((c) => c.pickupLocations(id, callNo))));
  h(library.command("requests").description("查询本人图书请求").option("--page <page>", "页码").option("--page-size <size>", "每页条数"),
    async (o: { page?: string; pageSize?: string }) => json(await withReader((c) => c.requests(optionalPositiveInteger(o.page, "--page"), optionalPositiveInteger(o.pageSize, "--page-size")))));
  h(library.command("request <request-id>").description("读取本人的一条图书请求详情"), async (id: string) => json(await withReader((c) => c.request(id))));
  for (const [name, type, desc] of [["reserve", 1, "预约一本图书"], ["entrust", 0, "提交一次跨校区图书委托"]] as const) {
    h(library.command(name).description(desc).requiredOption("--input <file>", "申请参数 JSON 文件"), async (o: { input: string }) => {
      const input = libraryRequestInput.parse(await readJsonFile<unknown>(o.input));
      return json(await withReader((c) => c.submitRequest(type, input)));
    });
  }
  h(library.command("cancel-request <request-id>").description("取消本人图书请求并回读"), async (id: string) => json(await withReader((c) => c.cancelRequest(id))));
  return library;
}

export function registerLibraryTools(tool: McpTool, s: LibraryServices): void {
  const { withPublic, withReader } = s, id = z.string().min(1);
  tool("library_search", "Search the NJU library catalog and report copy availability.", {
    query: z.string().min(1).describe("Title, author, ISBN, call number, or keywords"),
    field: z.enum(LIBRARY_SEARCH_FIELDS).optional().describe("Catalog field to search; omit for all fields"),
    page: z.number().int().min(1).optional().describe("One-based result page"),
    pageSize: z.number().int().min(1).optional().describe("Results per page"),
  }, ({ query, field, page, pageSize }) => withPublic((c) => c.search(query, field, page, pageSize)));
  tool("library_holdings", "List call numbers, locations, and availability for a catalog book.", { bookId: id.describe("Stable book ID returned by library_search") },
    ({ bookId }) => withPublic((c) => c.holdings(bookId)));
  tool("library_book", "读取指定图书详情。", { bookId: id }, ({ bookId }) => withPublic((c) => c.book(bookId)));
  tool("library_loans", "分页查询本人借阅。", { page: z.number().int().positive().optional(), pageSize: z.number().int().positive().optional() },
    ({ page, pageSize }) => s.loans(page, pageSize));
  tool("library_contacts", "查询图书馆本人联系信息和官方验证状态。", {}, () => withReader((c) => c.contacts()));
  tool("library_phone_code", "向 profile.phone 或用户明确指定的本人手机号发送一次官方验证码。", { phone: libraryPhone }, (a) => withReader((c) => c.sendPhoneCode(a.phone)), { destructiveHint: false });
  tool("library_phone_verify", "提交用户输入的本次官方验证码，保存并回读本人手机号验证状态。", { phone: libraryPhone, code: libraryPhoneCode },
    (a) => withReader((c) => c.verifyPhone(a.phone, a.code)), { destructiveHint: true });
  tool("library_email_verification", "向 profile.email 或用户指定的本人邮箱发送图书馆验证链接，由用户打开链接完成验证。", { email: z.email() },
    (a) => withReader((c) => c.sendEmailVerification(a.email)), { destructiveHint: false });
  tool("library_renew", "续借本人在借的一本图书，并回读延长后的应还日期。", { loanId: id }, (a) => withReader((c) => c.renew(a.loanId)), { destructiveHint: false });
  tool("library_request_options", "读取可申请馆藏、本人预约和委托资格及联系方式。", { bookId: id }, (a) => withReader((c) => c.requestOptions(a.bookId)));
  tool("library_pickup_locations", "读取指定书目索书号的预约、委托取书地点及分卷。", { bookId: id, callNo: id }, (a) => withReader((c) => c.pickupLocations(a.bookId, a.callNo)));
  tool("library_requests", "分页查询本人图书请求。", { page: z.number().int().positive().optional(), pageSize: z.number().int().positive().optional() },
    (a) => withReader((c) => c.requests(a.page, a.pageSize)));
  tool("library_request", "读取本人指定图书请求详情。", { requestId: id }, (a) => withReader((c) => c.request(a.requestId)));
  tool("library_reserve", "预约一本指定图书，取书地点由调用者指定；需要图书馆认可的已验证联系方式。", libraryRequestInput.shape,
    (a) => withReader((c) => c.submitRequest(1, a)), { destructiveHint: false });
  tool("library_entrust", "提交一次指定图书的跨校区委托，来源与取书地点由调用者指定。", libraryRequestInput.shape,
    (a) => withReader((c) => c.submitRequest(0, a)), { destructiveHint: false });
  tool("library_cancel_request", "取消本人指定图书请求并回读。", { requestId: id }, (a) => withReader((c) => c.cancelRequest(a.requestId)), { destructiveHint: true });
}
