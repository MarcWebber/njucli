import type { CourseOccurrence } from "./timetable-client.js";

export function scheduleToIcs(occurrences: CourseOccurrence[], generatedAt = new Date()): string {
  const stamp = generatedAt.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//njucli//NJU timetable//ZH-CN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:NJU 课表",
    ...occurrences.flatMap((e) => {
      const loc = [e.campus, e.location].filter(Boolean).join(" ");
      return [
        "BEGIN:VEVENT", `UID:${esc(e.occurrenceId)}@njucli`, `DTSTAMP:${stamp}`,
        `DTSTART;TZID=Asia/Shanghai:${e.date.replaceAll("-", "")}T${e.startTime.replace(":", "")}00`,
        `DTEND;TZID=Asia/Shanghai:${e.date.replaceAll("-", "")}T${e.endTime.replace(":", "")}00`,
        `SUMMARY:${esc(e.name)}`, ...(loc ? [`LOCATION:${esc(loc)}`] : []),
        ...(e.teachers.length ? [`DESCRIPTION:${esc(`教师：${e.teachers.join("、")}`)}`] : []), "END:VEVENT",
      ];
    }),
    "END:VCALENDAR", "",
  ];
  return lines.map(foldLine).join("\r\n");
}

const esc = (v: string) => v.replaceAll("\\", "\\\\").replaceAll("\n", "\\n").replaceAll(",", "\\,").replaceAll(";", "\\;");
function foldLine(value: string): string {
  const chunks: string[] = [];
  let cur = "";
  for (const ch of value) {
    if (Buffer.byteLength(cur + ch, "utf8") > 73) { chunks.push(cur); cur = ` ${ch}`; } else cur += ch;
  }
  return [...chunks, cur].join("\r\n");
}
