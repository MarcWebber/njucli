import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { errorEnvelope } from '../core/output.js';
import { redact } from '../core/redaction.js';

const OUTPUT = {
  outputSchema: {
    data: z.unknown().describe('The result returned by the corresponding NjuCLI service'),
  },
} as const;

const DOMAIN_LABELS: Record<string, string> = {
  auth: '认证与账号管理',
  box: '南大云盘与在线文档',
  campus: '校园资讯与综合日程',
  dorm: '宿舍电费绑定与充值记录',
  ehall: '教务与网上办事大厅',
  hospital: '校医院与医保服务',
  institution: '院系机构与教师通讯录',
  itxia: 'IT 侠维修预约',
  job: '南大就业指导中心',
  library: '图书馆与研修间',
  lms: '智汇南雍教学平台',
  mail: '南京大学校园邮箱',
  market: '南哪咸鱼公开帖文',
  pay: '校园卡余额与账单',
  se: '软件学院教学平台',
  self_service: '自助证明与云打印',
  software: '校园正版软件目录',
  sports: '体育场馆查询与办理链接',
  table: '南大协同表格',
  tex: '南大 LaTeX 在线协作',
  youth: '南大青年二课与志愿服务',
};

type WriteAnnotations = { destructiveHint: boolean; idempotentHint?: boolean };
type ActionEntry = {
  legacyName: string;
  domain: string;
  action: string;
  mode: 'read' | 'write';
  description: string;
  schema: z.ZodObject<z.ZodRawShape>;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  operation: (args: Record<string, unknown>) => Promise<unknown>;
};
type DomainBucket = { read: ActionEntry[]; write: ActionEntry[] };

export type McpTool = <S extends z.ZodRawShape>(
  name: string,
  description: string,
  inputSchema: S,
  operation: (args: z.output<z.ZodObject<S>>) => Promise<unknown>,
  write?: WriteAnnotations,
) => void;

function classifyTool(toolName: string): { domain: string; action: string } {
  if (toolName.startsWith('self_service_')) return { domain: 'self_service', action: toolName.slice('self_service_'.length) };
  if (toolName === 'upgrade' || toolName.startsWith('account_') || toolName.startsWith('auto_')) return { domain: 'auth', action: toolName };
  const sep = toolName.indexOf('_');
  if (sep < 1) return { domain: 'auth', action: toolName };
  return { domain: toolName.slice(0, sep), action: toolName.slice(sep + 1) };
}

function toJsonSchema(schema: z.ZodObject<z.ZodRawShape>): Record<string, unknown> {
  return z.toJSONSchema(schema, { unrepresentable: 'any' }) as Record<string, unknown>;
}

export async function startMcp(name: string, register: (tool: McpTool) => void, options?: { domains?: string[] | undefined }) {
  const [{ McpServer }, { StdioServerTransport }] = await Promise.all([
    import('@modelcontextprotocol/sdk/server/mcp.js'),
    import('@modelcontextprotocol/sdk/server/stdio.js'),
  ]);
  const allEntries: ActionEntry[] = [];
  const buckets = new Map<string, DomainBucket>();
  const tool: McpTool = (toolName, description, inputSchema, operation, write) => {
    const { domain, action } = classifyTool(toolName);
    const mode: 'read' | 'write' = write ? 'write' : 'read';
    const bucket = buckets.get(domain) ?? { read: [], write: [] };
    if (!buckets.has(domain)) buckets.set(domain, bucket);
    if ([...bucket.read, ...bucket.write].some((e) => e.action === action)) {
      throw new Error(`Duplicate MCP action: ${domain}.${action}`);
    }
    const entry: ActionEntry = {
      legacyName: toolName,
      domain,
      action,
      mode,
      description,
      schema: z.object(inputSchema),
      annotations: write
        ? { readOnlyHint: false, destructiveHint: write.destructiveHint, idempotentHint: write.idempotentHint ?? false, openWorldHint: true }
        : { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      operation: operation as (args: Record<string, unknown>) => Promise<unknown>,
    };
    bucket[mode].push(entry);
    allEntries.push(entry);
  };
  register(tool);

  const selectedDomains = options?.domains?.filter(Boolean);
  if (selectedDomains?.length) {
    const unknown = selectedDomains.filter((d) => !buckets.has(d));
    if (unknown.length) throw new AppError('INVALID_INPUT', `未知的业务域：${unknown.join('、')}`, { details: { availableDomains: [...buckets.keys()].sort() } });
  }
  const activeDomains = (selectedDomains?.length ? [...new Set(selectedDomains)] : [...buckets.keys()]).sort();
  const activeSet = new Set(activeDomains);
  const activeEntries = allEntries.filter((e) => activeSet.has(e.domain));

  const server = new McpServer({ name, version: '0.1.0' });
  const registerAgg = <S extends z.ZodRawShape>(
    toolName: string,
    description: string,
    inputSchema: S,
    annotations: ActionEntry['annotations'],
    operation: (args: z.output<z.ZodObject<S>>) => Promise<unknown>,
  ) => {
    const schema = z.object(inputSchema);
    server.registerTool<typeof OUTPUT.outputSchema, typeof schema>(
      toolName,
      { description, inputSchema: schema, ...OUTPUT, annotations },
      (args) => mcpResult(() => operation(args)),
    );
  };

  registerAgg(
    'njucli_help',
    '按需查询各业务域（domain）及具体操作（action）的参数 JSON Schema、必填字段、安全标注与用法说明。',
    {
      domain: z.string().trim().min(1).optional().describe('业务域名称，如 ehall、box、table'),
      action: z.string().trim().min(1).optional().describe('动作名称（如 honor_save）或原平铺工具名（如 ehall_honor_save）'),
    },
    { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async ({ domain, action }) => {
      if (action) {
        if (domain && !activeSet.has(domain)) throw new AppError('NOT_FOUND', `未挂载业务域：${domain}`);
        const matches = activeEntries.filter((e) =>
          (domain ? e.domain === domain && e.action === action : e.action === action) || e.legacyName === action);
        if (!matches.length) throw new AppError('NOT_FOUND', `未找到操作：${action}`);
        if (matches.length > 1) {
          throw new AppError('INVALID_INPUT', `操作名 ${action} 匹配多个业务域，请补充 domain`, {
            details: { matches: matches.map((m) => ({ domain: m.domain, action: m.action, legacyName: m.legacyName })) },
          });
        }
        const entry = matches[0]!;
        return {
          tool: `${entry.domain}_${entry.mode}`,
          domain: entry.domain,
          action: entry.action,
          legacyName: entry.legacyName,
          description: entry.description,
          annotations: entry.annotations,
          inputSchema: toJsonSchema(entry.schema),
        };
      }
      if (domain) {
        if (!activeSet.has(domain)) throw new AppError('NOT_FOUND', `未挂载业务域：${domain}`);
        const bucket = buckets.get(domain)!;
        const summarize = (e: ActionEntry) => {
          const js = toJsonSchema(e.schema);
          return {
            action: e.action,
            legacyName: e.legacyName,
            description: e.description,
            required: Array.isArray(js.required) ? js.required : [],
            ...(e.mode === 'write' ? { destructive: e.annotations.destructiveHint } : {}),
          };
        };
        return {
          domain,
          label: DOMAIN_LABELS[domain] ?? domain,
          readTool: bucket.read.length ? `${domain}_read` : null,
          writeTool: bucket.write.length ? `${domain}_write` : null,
          readActions: bucket.read.map(summarize),
          writeActions: bucket.write.map(summarize),
        };
      }
      return activeDomains.map((d) => {
        const b = buckets.get(d)!;
        return {
          domain: d,
          label: DOMAIN_LABELS[d] ?? d,
          readTool: b.read.length ? `${d}_read` : null,
          writeTool: b.write.length ? `${d}_write` : null,
          readCount: b.read.length,
          writeCount: b.write.length,
        };
      });
    },
  );

  for (const domain of activeDomains) {
    const bucket = buckets.get(domain)!, label = DOMAIN_LABELS[domain] ?? domain;
    for (const mode of ['read', 'write'] as const) {
      const list = bucket[mode];
      if (!list.length) continue;
      const byAction = new Map(list.map((e) => [e.action, e]));
      const actionNames = list.map((e) => e.action) as [string, ...string[]];
      const desc = mode === 'read'
        ? `${label}（${domain}）只读查询；调用 njucli_help 查询各 action 参数定义。`
        : `${label}（${domain}）写操作（高危动作须先预览确认）；调用 njucli_help 查询各 action 参数定义。`;
      const annotations = mode === 'read'
        ? { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true }
        : { readOnlyHint: false, destructiveHint: list.some((e) => e.annotations.destructiveHint), idempotentHint: false, openWorldHint: true };
      registerAgg(
        `${domain}_${mode}`,
        desc,
        {
          action: z.enum(actionNames).describe('操作名'),
          params: z.record(z.string(), z.unknown()).optional().describe('操作参数对象，可用 njucli_help 查询'),
        },
        annotations,
        async ({ action, params }) => {
          const entry = byAction.get(action);
          if (!entry) throw new AppError('NOT_FOUND', `未知操作：${domain}.${action}`);
          const parsed = entry.schema.safeParse(params ?? {});
          if (!parsed.success) {
            throw new AppError('INVALID_INPUT', `${domain}.${action} 参数校验失败：${parsed.error.issues.map((i) => `${i.path.join('.') || 'params'}: ${i.message}`).join('；')}`, {
              details: { domain, action, issues: parsed.error.issues, inputSchema: toJsonSchema(entry.schema) },
              hint: `请调用 njucli_help（domain="${domain}", action="${action}"）查看完整参数定义`,
            });
          }
          return entry.operation(parsed.data);
        },
      );
    }
  }

  await server.connect(new StdioServerTransport());
  return server;
}

async function mcpResult<T>(operation: () => Promise<T>) {
  try {
    const data = redact(await operation());
    return {
      content: [{ type: 'text' as const, text: JSON.stringify({ ok: true, data }, null, 2) }],
      structuredContent: { data },
    };
  } catch (error) {
    const payload = errorEnvelope(error);
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
      isError: true as const,
    };
  }
}
