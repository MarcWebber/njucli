import type { Command } from "commander";
import { z } from "zod";
import { handle, type CommandRuntime } from "../../../src/core/command.js";
import { optionalPositiveInteger } from "../../../src/core/options.js";
import type { McpTool } from "../../../src/mcp/tools.js";
import type { SeAssignment, SeCourse, SeCourseSummary, SeGrade, SeParticipantPage, SeServices } from "./client.js";

const NONE = "无";
const coursesText = (cs: SeCourseSummary[]) => cs.length ? cs.map((c) => `${c.name}\t${c.courseId}`).join("\n") : NONE;

export function registerSeCommands(program: Command, s: SeServices, runtime: CommandRuntime): Command {
  const se = program.command("se").description("使用软件学院教学支持系统");
  const h = (cmd: Command, fn: (...a: any[]) => Promise<{ data: unknown; text: string }>) => handle(cmd, runtime, fn);
  const run = s.run;

  h(se.command("courses").description("查询我的 SE 课程"), async () => { const data = await run((c) => c.courses()); return { data, text: coursesText(data) }; });
  h(se.command("catalog").description("遍历全部可见分类与分页，列出 SE 课程目录"), async () => { const data = await run((c) => c.catalog()); return { data, text: coursesText(data) }; });
  h(se.command("participants <course-id>").description("分页查询当前账号有权查看的课程名单").option("--page <page>", "页码，从 1 开始，每页 20 人"),
    async (courseId: string, o: { page?: string }) => {
      const data: SeParticipantPage = await run((c) => c.participants(String(optionalPositiveInteger(courseId, "course-id")), optionalPositiveInteger(o.page, "--page")));
      const rows = data.items.map((i) => `${i.name}\tMoodle ID: ${i.userId}\t${i.roles}\t${i.groups}`);
      return { data, text: [`课程 ${data.courseId} · 第 ${data.page} 页`, rows.length ? rows.join("\n") : NONE,
        ...(data.nextPage === null ? [] : [`下一页：njucli se participants ${data.courseId} --page ${data.nextPage}`])].join("\n") };
    });
  h(se.command("search <query>").description("搜索 SE 课程").option("--page <page>", "页码"), async (query: string, o: { page?: string }) => {
    const data = await run((c) => c.search(query, optionalPositiveInteger(o.page, "--page")));
    return { data, text: coursesText(data.items) };
  });
  h(se.command("course <course-id>").description("查询课程章节与活动"), async (courseId: string) => {
    const data: SeCourse = await run((c) => c.course(courseId));
    return { data, text: [data.name, ...data.sections.flatMap((sec) => [`[${sec.name}]`, ...sec.activities.map((a) => `${a.type}\t${a.name}\t${a.activityId}`)])].join("\n") };
  });
  h(se.command("assignments [course-id]").description("按截止时间列出作业；省略课程则查我的全部课程").option("--pending", "只列未提交、草稿或重新开放的作业"),
    async (courseId: string | undefined, o: { pending?: boolean }) => {
      const data: SeAssignment[] = await run((c) => c.assignments(courseId, o.pending));
      return { data, text: data.length ? data.map((a) => `${a.dueAt ?? "无截止时间"}\t${a.submissionStatus}\t${a.name}\t课程 ${a.courseId}\t作业 ${a.activityId}`).join("\n") : NONE };
    });
  h(se.command("assignment <activity-id>").description("读取作业要求、提交状态、截止时间与附件"), async (id: string) => {
    const a: SeAssignment = await run((c) => c.assignment(id));
    return { data: a, text: [`${a.name}\t${a.activityId}`, `提交：${a.submissionStatus ?? "未知"}`, `评分：${a.gradingStatus ?? "未知"}`, `截止：${a.dueAt ?? "未设置"}`,
      a.instructions, ...a.attachments.map((f) => `附件：${f.name}\t${f.url}`), ...a.submittedFiles.map((f) => `已交文件：${f.name}\t${f.url}`)].join("\n") };
  });
  h(se.command("download <activity-id> <file-name>").description("下载作业附件，替换指定输出文件").requiredOption("--output <path>", "保存路径").option("--submitted", "下载本人已交文件，默认下载作业要求附件"),
    async (id: string, name: string, o: { output: string; submitted?: boolean }) => {
      const data = await s.download(id, name, o.output, o.submitted);
      return { data, text: `${data.path}\t${data.bytes} bytes` };
    });
  h(se.command("grades <course-id>").description("查询课程成绩项"), async (courseId: string) => {
    const data: SeGrade[] = await run((c) => c.grades(courseId));
    return { data, text: data.length ? data.map((g) => `${g.item}\t${g.grade ?? "-"}\t${g.percentage ?? ""}\t${g.feedback ?? ""}`).join("\n") : NONE };
  });
  h(se.command("enroll <course-id>").description("提交一次 SE 自助选课"), async (courseId: string) => {
    const data = await run((c) => c.enroll(courseId, runtime.environment.NJUCLI_SE_ENROLMENT_KEY));
    return { data, text: coursesText([data]) };
  });
  h(se.command("submission-link <activity-id>").description("返回官方作业提交页，不上传或提交文件"), async (id: string) => {
    const data = await run((c) => c.submissionLink(id));
    return { data, text: `作业活动 ID：${data.activityId}\n官方提交页：${data.url}` };
  });
  return se;
}

export function registerSeTools(tool: McpTool, s: SeServices): void {
  const run = s.run;
  tool("se_courses", "List the signed-in user's Software School Moodle courses.", {}, () => run((c) => c.courses()));
  tool("se_catalog", "遍历当前账号可见的全部 SE 课程分类与分页，返回去重后的课程目录。", {}, () => run((c) => c.catalog()));
  tool("se_participants", "分页读取当前账号有权查看的单门课程名单；userId 为 Moodle 用户 ID。", { courseId: z.string().regex(/^[1-9]\d*$/), page: z.number().int().min(1).optional() },
    ({ courseId, page }) => run((c) => c.participants(courseId, page)));
  tool("se_search", "Search courses in the Software School Moodle catalog.", { query: z.string().min(1), page: z.number().int().min(1).optional() },
    ({ query, page }) => run((c) => c.search(query, page)));
  tool("se_assignments", "List assignments with deadlines and submission state, ordered by due date. Omit courseId for all my courses.",
    { courseId: z.string().regex(/^\d+$/).optional(), pending: z.boolean().optional() }, ({ courseId, pending }) => run((c) => c.assignments(courseId, pending)));
  tool("se_assignment", "Read assignment instructions, submission state, deadline, and attachment links.", { activityId: z.string().regex(/^\d+$/) },
    ({ activityId }) => run((c) => c.assignment(activityId)));
  tool("se_grades", "Read grade items for one Software School course.", { courseId: z.string().regex(/^\d+$/) }, ({ courseId }) => run((c) => c.grades(courseId)));
  tool("se_submission_link", "Return the official assignment edit page without uploading or submitting.", { activityId: z.string().regex(/^\d+$/) },
    ({ activityId }) => run((c) => c.submissionLink(activityId)));
  tool("se_enroll", "加入指定软件学院课程并回读；需要选课口令时提供 enrolmentKey。", { courseId: z.string().regex(/^[1-9]\d*$/), enrolmentKey: z.string().optional() },
    ({ courseId, enrolmentKey }) => run((c) => c.enroll(courseId, enrolmentKey)), { destructiveHint: false });
  tool("se_download", "下载指定作业附件，覆盖本地输出文件；submitted 选择本人已提交的附件。",
    { activityId: z.string().regex(/^[1-9]\d*$/), fileName: z.string().min(1), output: z.string().min(1), submitted: z.boolean().optional() },
    ({ activityId, fileName, output, submitted }) => s.download(activityId, fileName, output, submitted), { destructiveHint: true });
  tool("se_course", "读取软件学院课程详情。", { courseId: z.string().regex(/^[1-9]\d*$/) }, ({ courseId }) => run((c) => c.course(courseId)));
}
