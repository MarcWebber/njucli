import type { FetchMessageObject, ImapFlow } from "imapflow";
import { readFile, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import type { AccountRecord } from "../../../src/account/types.js";
import type { SkillRuntime } from "../../../src/app/runtime.js";
import { withBrowserSession, type BrowserSession } from "../../../src/auth/browser-session.js";
import type { AuthCredentials } from "../../../src/auth/types.js";
import { AppError } from "../../../src/core/errors.js";
import { readJsonFile, saveFile, writeJsonFile } from "../../../src/core/fs.js";

const MAIL_URL = "https://mail.nju.edu.cn/";
export const mailSendInput = z.strictObject({
  to: z.array(z.email()).min(1).describe("收件人邮箱地址"),
  cc: z.array(z.email()).optional(),
  bcc: z.array(z.email()).optional(),
  subject: z.string().trim().min(1),
  text: z.string().optional(),
  html: z.string().optional(),
  attachments: z.array(z.string().min(1)).optional().describe("本地附件路径"),
  inReplyTo: z.string().min(1).optional().describe("回复原邮件的 Message-ID"),
  references: z.array(z.string().min(1)).optional(),
}).refine((i) => Boolean(i.text?.trim() || i.html?.trim()), { message: "请提供 text 或 html 正文" });
export type MailSendInput = z.output<typeof mailSendInput>;
export type MailBinding = { address?: string; password: string };
type MailCredentials = { address: string; password: string };
interface MailAccounts { current: string | null; mailboxes: MailCredentials[] }
interface MailQuery { folder?: string | undefined; unread?: boolean | undefined; limit?: number | undefined; before?: number | undefined }
export type MailServices = ReturnType<typeof createMailServices>;

export function createMailServices({ accountStore }: SkillRuntime) {
  const client = async () => new MailClient((await accountStore.current()).configDir);
  return {
    bind: async (credentials?: MailBinding) => bindMailAccount(await accountStore.current(), credentials),
    accounts: async () => (await client()).accounts(),
    use: async (address: string) => (await client()).use(address),
    status: async () => (await client()).status(),
    unbind: async (address?: string) => (await client()).unbind(address),
    folders: async () => (await client()).folders(),
    list: async (o?: MailQuery) => (await client()).list(o),
    search: async (q: string, o?: MailQuery) => (await client()).search(q, o),
    read: async (id: string) => (await client()).read(id),
    download: async (id: string, att: number, out: string) => (await client()).download(id, att, out),
    send: async (input: MailSendInput) => (await client()).send(input),
  };
}

async function bindMailAccount(account: AccountRecord, credentials?: MailBinding) {
  const client = new MailClient(account.configDir);
  if (credentials) {
    const username = credentials.address ?? (await readJsonFile<AuthCredentials>(join(account.configDir, "auth.json")))?.username;
    if (!username) throw new AppError("INVALID_INPUT", "请提供 --address 或先保存统一认证账号");
    return client.bind(username.includes("@") ? username : `${username}@smail.nju.edu.cn`, credentials.password);
  }
  const status = await client.status();
  if (status.bound) { await client.folders(); return { bound: true, address: status.address! }; }
  return withBrowserSession(account, false, (s) => bindMailBrowser(s, client));
}

async function bindMailBrowser(session: BrowserSession, client: MailClient) {
  await session.login(MAIL_URL, (u) => u.origin === new URL(MAIL_URL).origin && u.pathname === "/cgi-bin/frame_html");
  const page = await session.page(), address = (await page.locator("#useraddr").innerText()).trim();
  if (!/^[^\s@]+@(?:smail\.)?nju\.edu\.cn$/i.test(address)) throw new Error("邮箱页面未返回完整南大邮箱地址");
  const settings = page.frameLocator("#mainFrame"), imap = settings.locator("#openimap");
  await page.getByRole("link", { name: "设置", exact: true }).click();
  await settings.getByRole("link", { name: "客户端设置", exact: true }).click();
  if (!await imap.isChecked()) {
    await imap.check();
    const [res] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === "/cgi-bin/setting4" && r.request().method() === "POST"),
      settings.locator("#sendbtn").click(),
    ]);
    if (!res.ok()) throw new Error(`保存邮箱客户端设置失败：HTTP ${res.status()}`);
    await res.finished();
    await page.getByRole("link", { name: "设置", exact: true }).click();
    await settings.getByRole("link", { name: "客户端设置", exact: true }).click();
    if (!await imap.isChecked()) throw new Error("IMAP 服务开启后回读未生效");
  }
  await page.getByRole("link", { name: "微信绑定", exact: true }).click();
  const [gen] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === "/cgi-bin/wx_token" && r.request().method() === "POST"
      && new URLSearchParams(r.request().postData() ?? "").get("act") === "add_spwd", { timeout: 30_000 }),
    settings.getByRole("link", { name: "生成新密码", exact: true }).click(),
  ]);
  if (!gen.ok()) throw new Error(`生成邮箱专用密码失败：HTTP ${gen.status()}`);
  const result = await gen.json() as { errcode: string | number; data?: { passwd?: string } };
  if (String(result.errcode) !== "0" || !result.data?.passwd) throw new Error("官方邮箱未返回专用密码，请查看官方页面的安全验证提示");
  return client.bind(address, result.data.passwd);
}

export class MailClient {
  private readonly credentialsPath: string;
  constructor(accountDir: string) { this.credentialsPath = join(accountDir, "mail.json"); }
  private saved = async (): Promise<MailAccounts> => (await readJsonFile<MailAccounts>(this.credentialsPath)) ?? { current: null, mailboxes: [] };

  async bind(address: string, password: string) {
    const creds = { address: address.trim(), password };
    await this.connect(creds, async (c) => { await c.mailboxOpen("INBOX", { readOnly: true }); });
    const s = await this.saved();
    await writeJsonFile(this.credentialsPath, { current: creds.address, mailboxes: [...s.mailboxes.filter((m) => m.address !== creds.address), creds] });
    return { bound: true, address: creds.address };
  }
  accounts = async () => { const s = await this.saved(); return s.mailboxes.map(({ address }) => ({ address, current: address === s.current })); };
  async use(address: string) {
    const s = await this.saved();
    if (!s.mailboxes.some((m) => m.address === address)) throw new AppError("NOT_FOUND", `邮箱尚未绑定：${address}`);
    await writeJsonFile(this.credentialsPath, { ...s, current: address });
    return { address };
  }
  status = async () => { const s = await this.saved(); return { bound: s.mailboxes.length > 0, address: s.current }; };
  async unbind(address?: string) {
    const s = await this.saved(), target = address ?? s.current, mailboxes = s.mailboxes.filter((m) => m.address !== target), removed = mailboxes.length !== s.mailboxes.length;
    if (removed) {
      if (!mailboxes.length) await unlink(this.credentialsPath);
      else await writeJsonFile(this.credentialsPath, { current: s.current === target ? mailboxes[0]!.address : s.current, mailboxes });
    }
    return { removed };
  }

  folders = () => this.session(async (c) => (await c.list()).map((f) => ({ path: f.path, name: f.name, selectable: !f.flags.has("\\Noselect") })));

  list = (o: MailQuery = {}, query?: string) => this.session(async (c, address) => {
    const folder = await c.mailboxOpen(o.folder ?? "INBOX", { readOnly: true });
    const found = await c.search({ all: true, ...(o.unread ? { seen: false } : {}), ...(query === undefined ? {} : { text: query }), ...(o.before === undefined ? {} : { uid: `1:${Math.max(1, o.before - 1)}` }) }, { uid: true });
    if (!Array.isArray(found)) throw new Error("IMAP SEARCH 未返回邮件标识列表");
    const uids = found.filter((uid) => o.before === undefined || uid < o.before).sort((a, b) => b - a), page = uids.slice(0, o.limit ?? 20);
    const rows = page.length ? await c.fetchAll(page, { envelope: true, flags: true }, { uid: true }) : [];
    return {
      items: rows.sort((a, b) => b.uid - a.uid).map((r) => ({ id: Buffer.from(JSON.stringify([address, folder.path, String(folder.uidValidity), r.uid])).toString("base64url"), ...summary(r) })),
      nextBefore: uids.length > page.length ? page.at(-1)! : null,
    };
  });
  search = (query: string, o: MailQuery = {}) => this.list(o, query);

  async read(id: string) {
    const { row, parsed } = await this.message(id);
    return {
      id, ...summary(row), text: parsed.text ?? "", messageId: parsed.messageId ?? null,
      references: typeof parsed.references === "string" ? [parsed.references] : parsed.references ?? [],
      attachments: parsed.attachments.map((f, i) => ({ id: String(i + 1), name: f.filename ?? null, contentType: f.contentType, bytes: f.size })),
    };
  }
  async download(id: string, attachment: number, output: string) {
    const file = (await this.message(id)).parsed.attachments[attachment - 1];
    if (!file) throw new AppError("NOT_FOUND", "附件不存在，请使用 mail read 返回的附件编号");
    return saveFile(output, file.content);
  }

  async send(input: MailSendInput) {
    const creds = await this.credentials();
    const attachments = await Promise.all((input.attachments ?? []).map(async (p) => ({ filename: basename(p), content: await readFile(p) })));
    const { default: nodemailer } = await import("nodemailer");
    const transport = nodemailer.createTransport({
      host: "smtp.exmail.qq.com", port: 465, secure: true, auth: { user: creds.address, pass: creds.password },
      logger: false, debug: false, disableFileAccess: true, disableUrlAccess: true,
    });
    try {
      const info = await transport.sendMail({ ...input, from: creds.address, attachments });
      const res = { from: creds.address, messageId: info.messageId, accepted: info.accepted, rejected: info.rejected, response: info.response };
      if (info.rejected.length || !info.accepted.length) throw new AppError("REMOTE_UNAVAILABLE", "SMTP 仅接收了部分收件人，请按返回结果处理剩余收件人", { details: res });
      return { ...res, delivery: "smtp-accepted" as const };
    } finally { transport.close(); }
  }

  private async message(id: string) {
    const [address, folder, validity, uid] = JSON.parse(Buffer.from(id, "base64url").toString("utf8")) as [string, string, string, number];
    const { simpleParser } = await import("mailparser");
    return this.session(async (c) => {
      const mailbox = await c.mailboxOpen(folder, { readOnly: true });
      if (String(mailbox.uidValidity) !== validity) throw new AppError("NOT_FOUND", "邮件夹标识已变化，请重新查询邮件列表");
      const row = await c.fetchOne(uid, { source: true, envelope: true, flags: true }, { uid: true });
      if (!row || !row.source) throw new AppError("NOT_FOUND", "邮件已移走或删除，请重新查询邮件列表");
      return { row, parsed: await simpleParser(row.source, { skipTextToHtml: true, skipImageLinks: true }) };
    }, address);
  }

  private async session<T>(op: (client: ImapFlow, address: string) => Promise<T>, address?: string): Promise<T> {
    const creds = await this.credentials(address);
    return this.connect(creds, (c) => op(c, creds.address));
  }
  private async credentials(address?: string): Promise<MailCredentials> {
    const s = await this.saved(), creds = s.mailboxes.find((m) => m.address === (address ?? s.current));
    if (!creds) throw new AppError("AUTH_REQUIRED", `邮箱尚未绑定：${address ?? s.current ?? "请运行 mail bind"}`, { authCommand: "njucli mail bind" });
    return creds;
  }
  private async connect<T>(creds: MailCredentials, op: (client: ImapFlow) => Promise<T>): Promise<T> {
    const { ImapFlow: Client } = await import("imapflow");
    const client = new Client({ host: "imap.exmail.qq.com", port: 993, secure: true, auth: { user: creds.address, pass: creds.password }, logger: false, disableAutoIdle: true });
    // ImapFlow emits socket errors as well as rejecting pending commands.
    let connErr: Error | undefined;
    client.on("error", (err: Error) => { connErr = err; });
    try { await client.connect(); const res = await op(client); if (connErr) throw connErr; return res; }
    finally { client.close(); }
  }
}

function summary(row: FetchMessageObject) {
  if (!row.envelope || !row.flags) throw new Error("IMAP FETCH 缺少邮件头或标记");
  return { subject: row.envelope.subject ?? "", from: row.envelope.from ?? [], to: row.envelope.to ?? [],
    date: row.envelope.date instanceof Date ? row.envelope.date.toISOString() : row.envelope.date ?? null, unread: !row.flags.has("\\Seen") };
}
