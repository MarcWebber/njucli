import type { Command } from "commander";
import { z } from "zod";
import { handle, type CommandRuntime } from "../../../src/core/command.js";
import { AppError } from "../../../src/core/errors.js";
import { saveFile } from "../../../src/core/fs.js";
import { readJsonInput } from "../../../src/core/guards.js";
import { optionalPositiveInteger } from "../../../src/core/options.js";
import type { McpTool } from "../../../src/mcp/tools.js";
import type { LmsServices } from "./client.js";

const timestamp = z.iso.datetime({ offset: true, precision: 0 }).transform((v) => new Date(v).toISOString().replace(".000Z", "Z"));
const assignmentInput = z.object({ title: z.string().trim().min(1), description: z.string().trim().min(1), endTime: timestamp, startTime: timestamp.optional() })
  .strict().refine((i) => !i.startTime || Date.parse(i.startTime) < Date.parse(i.endTime), { message: "startTime 必须早于 endTime" });
export type AssignmentInput = z.infer<typeof assignmentInput>;
const positiveId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const assignmentUpdate = z.object({ title: z.string().trim().min(1).optional(), description: z.string().trim().min(1).optional(),
  endTime: timestamp.optional(), startTime: timestamp.nullable().optional(), uploadIds: z.array(positiveId).optional() }).strict().refine((i) => Object.keys(i).length > 0, "至少提供一个修改字段");
export type AssignmentUpdate = z.infer<typeof assignmentUpdate>;
const submissionInput = z.object({ comment: z.string().trim().optional(), uploadIds: z.array(positiveId).optional(),
  draft: z.boolean().optional(), multipleChoiceTitle: z.string().trim().min(1).optional() }).strict().refine((i) => !!i.comment || !!i.uploadIds?.length, "提供 comment 或非空 uploadIds");
export type SubmissionInput = z.infer<typeof submissionInput>;

const json = (data: unknown) => ({ data, text: JSON.stringify(data, null, 2) });
const id = (v: string) => optionalPositiveInteger(v, "编号")!;

export function registerLmsCommands(program: Command, run: LmsServices, runtime: CommandRuntime): Command {
  const lms = program.command("lms").description("智汇南雍：课程、课件、作业、测试与助教作业创建");
  const h = (cmd: Command, fn: (...a: any[]) => Promise<{ data: unknown; text: string }>) => handle(cmd, runtime, fn);

  h(lms.command("courses [query]").description("分页查询我的课程及教学权限").option("--page <number>", "页码，从 1 开始"),
    async (query: string | undefined, o: { page?: string }) => {
      const data = await run((c) => c.courses(optionalPositiveInteger(o.page, "--page"), query));
      return { data, text: data.courses.map((i) => `${i.id}\t${i.name}\t${i.is_instructor ? "教学权限" : "学生"}\n${i.url}`).join("\n") + `\n共 ${data.total} 门；${data.nextPage ? `下一页：--page ${data.nextPage}` : "已到末页"}` };
    });
  h(lms.command("course <course-id>").description("查看课程信息、学期与起止日期"), async (cid: string) => json(await run((c) => c.course(id(cid)))));
  h(lms.command("activities <course-id>").description("读取课程课件等学习活动及附件信息"), async (cid: string) => json(await run((c) => c.activities(id(cid)))));
  h(lms.command("assignments <course-id>").description("分页读取作业类型活动；测试类型使用 exams").option("--page <number>", "页码，从 1 开始"),
    async (cid: string, o: { page?: string }) => json(await run((c) => c.assignments(id(cid), optionalPositiveInteger(o.page, "--page")))));
  h(lms.command("assignment <activity-id>").description("读取作业正文、截止时间、发布状态与附件"), async (aid: string) => json(await run((c) => c.assignment(id(aid)))));
  h(lms.command("exams <course-id>").description("列出测试类型活动，包括使用测试布置的书面作业"), async (cid: string) => json(await run((c) => c.exams(id(cid)))));
  h(lms.command("todos").description("查询平台首页待办"), async () => json(await run((c) => c.todos())));
  h(lms.command("file <upload-id>").description("查询单个文件的名称、状态与下载权限"), async (uid: string) => json(await run((c) => c.file(id(uid)))));
  h(lms.command("download <upload-id>").description("下载单个课件或作业附件").requiredOption("--output <path>", "保存路径，同名覆盖"),
    async (uid: string, o: { output: string }) => json(await saveFile(o.output, await run((c) => c.download(id(uid))))));
  h(lms.command("upload <course-id> <path>").description("上传一个本地文件，返回可用于作业或提交的文件编号"), async (cid: string, p: string) => json(await run((c) => c.upload(id(cid), p))));
  h(lms.command("delete-file <upload-id>").description("删除指定文件并回读"), async (uid: string) => json(await run((c) => c.deleteFile(id(uid)))));
  h(lms.command("create-assignment <course-id>").description("助教或教师创建个人作业草稿并回读")
    .requiredOption("--input <path>", "JSON：title、description、endTime，可选 startTime").option("--publish", "创建并发布作业").option("--notify", "发布时发送平台邮件及待办通知，配合 --publish"),
    async (cid: string, o: { input: string; publish?: boolean; notify?: boolean }) => {
      const target = id(cid);
      if (o.notify && !o.publish) throw new AppError("INVALID_INPUT", "--notify 需配合 --publish 使用");
      const input = await readJsonInput(o.input, assignmentInput, "作业输入文件");
      return json(await run((c) => c.createAssignment(target, input, o.publish, o.notify)));
    });
  h(lms.command("update-assignment <activity-id>").description("修改已有作业的标题、正文、时间或附件并回读").requiredOption("--input <path>", "JSON：title、description、startTime、endTime、uploadIds 均可选"),
    async (aid: string, o: { input: string }) => { const v = await readJsonInput(o.input, assignmentUpdate, "作业修改文件"); return json(await run((c) => c.updateAssignment(id(aid), v))); });
  for (const [name, pub] of [["publish-assignment", true], ["unpublish-assignment", false]] as const) {
    h(lms.command(`${name} <activity-id>`).description(pub ? "发布已有作业并回读，关闭通知" : "取消发布已有作业并回读"), async (aid: string) => json(await run((c) => c.publishAssignment(id(aid), pub))));
  }
  h(lms.command("delete-assignment <activity-id>").description("删除已有作业并回读"), async (aid: string) => json(await run((c) => c.deleteAssignment(id(aid)))));
  h(lms.command("submissions <activity-id>").description("查询本人对目标作业的提交与草稿记录"), async (aid: string) => json(await run((c) => c.submissions(id(aid)))));
  h(lms.command("submit-assignment <activity-id>").description("提交本人作业或保存提交草稿并回读").requiredOption("--input <path>", "JSON：comment、uploadIds，可选 draft、multipleChoiceTitle"),
    async (aid: string, o: { input: string }) => { const v = await readJsonInput(o.input, submissionInput, "提交文件"); return json(await run((c) => c.submitAssignment(id(aid), v))); });
  h(lms.command("retract-submission <activity-id> <submission-id>").description("撤回本人指定提交并回读"),
    async (aid: string, sid: string) => json(await run((c) => c.retractSubmission(id(aid), id(sid)))));
  return lms;
}

export function registerLmsTools(tool: McpTool, run: LmsServices): void {
  const numId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER), page = numId.optional();
  tool("lms_courses", "分页查询智汇南雍课程及教学权限，用 nextPage 翻页。", { page, query: z.string().optional() }, ({ page, query }) => run((c) => c.courses(page, query)));
  tool("lms_course", "读取智汇南雍课程信息与学期。", { courseId: numId }, ({ courseId }) => run((c) => c.course(courseId)));
  tool("lms_activities", "读取智汇南雍课件等学习活动及附件信息。", { courseId: numId }, ({ courseId }) => run((c) => c.activities(courseId)));
  tool("lms_assignments", "分页查询智汇南雍作业类型活动；测试类型使用 lms_exams。", { courseId: numId, page }, ({ courseId, page }) => run((c) => c.assignments(courseId, page)));
  tool("lms_assignment", "读取作业正文、截止时间、发布状态及附件。", { activityId: numId }, ({ activityId }) => run((c) => c.assignment(activityId)));
  tool("lms_exams", "查询智汇南雍测试类型活动，包括使用测试布置的书面作业。", { courseId: numId }, ({ courseId }) => run((c) => c.exams(courseId)));
  tool("lms_todos", "读取智汇南雍首页待办。", {}, () => run((c) => c.todos()));
  tool("lms_file", "读取单个文件的元数据与下载权限。", { uploadId: numId }, ({ uploadId }) => run((c) => c.file(uploadId)));
  tool("lms_download", "下载单个课件或作业附件到本地文件。", { uploadId: numId, output: z.string().min(1) }, async ({ uploadId, output }) => saveFile(output, await run((c) => c.download(uploadId))), { destructiveHint: false });
  tool("lms_upload", "上传一个本地文件并回读就绪状态。", { courseId: numId, path: z.string().min(1) }, ({ courseId, path }) => run((c) => c.upload(courseId, path)), { destructiveHint: false });
  tool("lms_delete_file", "删除指定文件并回读。", { uploadId: numId }, ({ uploadId }) => run((c) => c.deleteFile(uploadId)), { destructiveHint: true });
  tool("lms_create_assignment", "助教或教师创建个人作业草稿并回读；publish 发布，notify 随发布发送平台通知。", { courseId: numId, input: assignmentInput, publish: z.boolean().optional(), notify: z.boolean().optional() },
    ({ courseId, input, publish, notify }) => {
      if (notify && !publish) throw new AppError("INVALID_INPUT", "notify 需配合 publish 使用");
      return run((c) => c.createAssignment(courseId, input, publish, notify));
    }, { destructiveHint: false });
  tool("lms_update_assignment", "修改已有作业并回读，保留原有评分及完成条件。", { activityId: numId, input: assignmentUpdate }, ({ activityId, input }) => run((c) => c.updateAssignment(activityId, input)), { destructiveHint: false });
  tool("lms_publish_assignment", "发布已有作业并回读，关闭通知。", { activityId: numId }, ({ activityId }) => run((c) => c.publishAssignment(activityId, true)), { destructiveHint: false });
  tool("lms_unpublish_assignment", "取消发布已有作业并回读。", { activityId: numId }, ({ activityId }) => run((c) => c.publishAssignment(activityId, false)), { destructiveHint: false });
  tool("lms_delete_assignment", "删除目标作业并回读。", { activityId: numId }, ({ activityId }) => run((c) => c.deleteAssignment(activityId)), { destructiveHint: true });
  tool("lms_submissions", "查询本人对目标作业的提交与草稿记录。", { activityId: numId }, ({ activityId }) => run((c) => c.submissions(activityId)));
  tool("lms_submit_assignment", "提交本人作业或保存提交草稿并回读。", { activityId: numId, input: submissionInput }, ({ activityId, input }) => run((c) => c.submitAssignment(activityId, input)), { destructiveHint: false });
  tool("lms_retract_submission", "撤回本人指定提交并回读。", { activityId: numId, submissionId: numId }, ({ activityId, submissionId }) => run((c) => c.retractSubmission(activityId, submissionId)), { destructiveHint: true });
}
