import {
  dayKey,
  normalizeScheduleTime,
  normalizeScheduleDay,
  dayFromSessionDate,
  parseProgramSchedule,
  weekdayName,
} from "@/lib/programs/schedule";
import type { Json } from "@/lib/supabase/types";

export type AttendanceSessionOption = { key: string; start: string; end: string; sessionIds: string[] };

export function validAttendanceDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Explicit dates do not recur merely because their weekday matches. */
export function attendanceSessionsForDate(date: string, sessions: Array<{ id: string; session_date: string | null; day_of_week: string | null; start_time: string; end_time: string | null }>, legacySchedules: Array<Json | null> = []): AttendanceSessionOption[] {
  if (!validAttendanceDate(date)) return [];
  const day = dayFromSessionDate(date);
  const options = new Map<string, AttendanceSessionOption>();
  function add(startValue: string, endValue: string | null, id?: string) {
    const start = normalizeScheduleTime(startValue), end = normalizeScheduleTime(endValue || "") || start;
    if (!start) return;
    const key = `${start}|${end}`;
    const option = options.get(key) ?? { key, start, end, sessionIds: [] };
    if (id && !option.sessionIds.includes(id)) option.sessionIds.push(id);
    options.set(key, option);
  }
  for (const session of sessions) {
    if (session.session_date ? session.session_date === date : normalizeScheduleDay(session.day_of_week || "") === day)
      add(session.start_time, session.end_time, session.id);
  }
  if (!sessions.length) for (const schedule of legacySchedules) {
    for (const row of parseProgramSchedule(schedule)) {
      if (row.date ? row.date === date : row.day === day) add(row.start, row.end);
    }
  }
  return [...options.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export type AttendanceLinkLesson = {
  program: { id: string };
  date: Date;
  start: string;
  end: string;
};

export function attendanceMarkHref(slug: string, lesson: AttendanceLinkLesson, basePath?: string) {
  const params = new URLSearchParams({
    date: dayKey(lesson.date),
    day: weekdayName(lesson.date),
    start: normalizeScheduleTime(lesson.start) || lesson.start,
    end: normalizeScheduleTime(lesson.end) || lesson.end || lesson.start,
  });
  return `${basePath ?? `/m/${slug}/teacher/classes`}/${lesson.program.id}/attendance/mark?${params.toString()}`;
}

export function attendanceHistoryHref(slug: string, programId: string, basePath?: string, from = "classes") {
  const params = new URLSearchParams({ from });
  return `${basePath ?? `/m/${slug}/teacher/classes`}/${programId}/attendance?${params.toString()}`;
}
