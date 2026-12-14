import type { SkillRuntime } from "../../../src/app/runtime.js";
import { addDays, parseCampusDate, weekRange } from "../../../src/core/dates.js";
import { AppError } from "../../../src/core/errors.js";
import { saveFile } from "../../../src/core/fs.js";
import type { FetchLike } from "../../../src/core/types.js";
import { scheduleToIcs } from "./ics.js";
import { GraduateCourseSelectionClient } from "./selection-client.js";
import {
  EHallTimetableClient, type AcademicTerm, type CourseOccurrence, type CourseRow,
  type CourseSchedule, type TermDateRow, type TermRow,
} from "./timetable-client.js";

export type EHallServices = ReturnType<typeof createEHallServices>;

export function createEHallServices({ withBrowser }: SkillRuntime) {
  const run = <T>(op: (fetch: FetchLike, configDir: string) => Promise<T>) => withBrowser("ehall", (s, a) => op(s.request, a.configDir));
  const selection = <T>(op: (client: GraduateCourseSelectionClient) => Promise<T>) => withBrowser("selection", (s) => op(new GraduateCourseSelectionClient(s.request)));
  const withTimetable = <T>(op: (client: EHallTimetableClient) => Promise<T>): Promise<T> => {
    let client: EHallTimetableClient;
    return withBrowser("timetable", () => op(client), async (s) => { client = new EHallTimetableClient(s.request); await client.currentTerm(); return true; });
  };
  const schedule = (termId?: string): Promise<CourseSchedule> => withTimetable(async (client) => {
    const [row, dates] = await Promise.all([
      termId ? client.listTerms().then((ts) => ts.find((t) => t.DM === termId)) : client.currentTerm(),
      client.listTermDates(),
    ]);
    if (!row) throw new AppError("NOT_FOUND", `没有找到学期 ${termId ?? "当前学期"}`);
    const term = mapTerm(row, dates);
    return { term, courses: (await client.listSchedule(term.id)).map(mapCourse) };
  });

  return {
    run,
    selection,
    terms: () => withTimetable(async (c) => {
      const [terms, dates] = await Promise.all([c.listTerms(), c.listTermDates()]);
      return terms.map((t) => mapTerm(t, dates));
    }),
    currentTerm: () => withTimetable(async (c) => mapTerm(await c.currentTerm(), await c.listTermDates())),
    schedule,
    today: async (input?: string, termId?: string) => {
      const date = parseCampusDate(input);
      return expandSchedule(await schedule(termId)).filter((e) => e.date === date);
    },
    week: async (input?: string, termId?: string) => {
      const range = weekRange(parseCampusDate(input));
      return expandSchedule(await schedule(termId)).filter((e) => e.date >= range.from && e.date <= range.to);
    },
    next: async (termId?: string) => {
      const now = Date.now();
      return expandSchedule(await schedule(termId)).find((e) => new Date(`${e.date}T${e.endTime}:00+08:00`).getTime() > now) ?? null;
    },
    export: async (path: string, termId?: string) => {
      const occurrences = expandSchedule(await schedule(termId));
      return { path: (await saveFile(path, scheduleToIcs(occurrences))).path, eventCount: occurrences.length };
    },
  };
}

const PERIODS = [
  ["08:00", "08:50"], ["09:00", "09:50"], ["10:10", "11:00"], ["11:10", "12:00"],
  ["14:00", "14:50"], ["15:00", "15:50"], ["16:10", "17:00"], ["17:10", "18:00"],
  ["18:30", "19:20"], ["19:30", "20:20"], ["20:30", "21:20"], ["21:30", "22:20"], ["22:30", "23:20"],
] as const;

function expandSchedule(schedule: CourseSchedule): CourseOccurrence[] {
  if (!schedule.term.startsOn) {
    throw new AppError("REMOTE_SCHEMA_CHANGED", "课表学期缺少开始日期，无法映射到自然日", { details: { contract: "nju-ehall-wdkb-v1", term: schedule.term.id } });
  }
  const entries: CourseOccurrence[] = [];
  for (const c of schedule.courses) for (const a of c.arrangements) for (const w of a.weeks) {
    const date = addDays(schedule.term.startsOn, (w - 1) * 7 + a.weekday - 1);
    entries.push({ occurrenceId: `${c.teachingClassId}:${date}:${a.startPeriod}`, name: c.name, teachers: c.teachers, date,
      startTime: a.startTime, endTime: a.endTime, location: a.location, campus: a.campus });
  }
  return entries.sort((a, b) => `${a.date}T${a.startTime}`.localeCompare(`${b.date}T${b.startTime}`) || a.name.localeCompare(b.name, "zh-CN"));
}

const mapTerm = (t: TermRow, dates: TermDateRow[]): AcademicTerm => {
  const s = dates.find((d) => `${d.XN}-${d.XQ}` === t.DM);
  return { id: t.DM, name: t.MC, startsOn: s ? parseCampusDate(s.XQKSRQ.slice(0, 10)) : null };
};

function mapCourse(r: CourseRow) {
  const free = r.KSJC === 0 && r.JSJC === 0, start = PERIODS[r.KSJC - 1], end = PERIODS[r.JSJC - 1];
  if (!free && (!start || !end || r.JSJC < r.KSJC || r.SKXQ < 1 || r.SKXQ > 7)) {
    throw new AppError("REMOTE_SCHEMA_CHANGED", "课表节次或星期超出已知范围", {
      details: { contract: "nju-ehall-wdkb-v1", teachingClassId: r.JXBID, startPeriod: r.KSJC, endPeriod: r.JSJC, weekday: r.SKXQ },
    });
  }
  const weeks = [...r.SKZC].map((v, i) => (v === "1" ? i + 1 : null)).filter((v): v is number => v !== null);
  return {
    teachingClassId: r.JXBID, name: r.KCM, teachers: r.SKJS?.trim()?.split(/[,，、;/]+/).map((s) => s.trim()).filter(Boolean) ?? [],
    arrangements: weeks.length === 0 || free ? [] : [{
      weekday: r.SKXQ, startPeriod: r.KSJC, startTime: start![0], endTime: end![1],
      weeks, location: r.JASMC?.trim() || null, campus: r.XXXQDM_DISPLAY?.trim() || null,
    }],
  };
}
