import type { Database } from "@/lib/supabase/types";

type Program = Database["public"]["Tables"]["programs"]["Row"];
type Track = Database["public"]["Tables"]["program_tracks"]["Row"];
type Profile = Database["public"]["Tables"]["profiles"]["Row"];
export const liveScheduleChangeStates = [
  "awaiting_acceptance",
  "processing",
  "scheduled",
  "cancelling",
  "review",
];
export function validateScheduleSelection(
  program: Program,
  tracks: Track[],
  selected: string[],
  student: Profile,
  now = new Date(),
) {
  const active = tracks.filter((t) => t.is_active);
  const ids = new Set(selected);
  if (
    !ids.size ||
    ids.size !== selected.length ||
    selected.some((id) => !active.some((t) => t.id === id))
  )
    throw Error("Choose available class sections.");
  const count = Math.min(
    Math.max(program.track_selection_count || 1, 1),
    active.length,
  );
  if (
    (program.track_selection_mode === "exact" && ids.size !== count) ||
    (program.track_selection_mode === "minimum" && ids.size < count) ||
    (program.track_selection_mode === "maximum" && ids.size > count)
  )
    throw Error(
      "The selected sections do not meet this class's schedule rules.",
    );
  let age: number | null = /^\d+$/.test(student.age || "")
    ? Number(student.age)
    : null;
  if (student.date_of_birth) {
    const dob = new Date(`${student.date_of_birth}T12:00:00Z`);
    age =
      now.getUTCFullYear() -
      dob.getUTCFullYear() -
      (now.getUTCMonth() < dob.getUTCMonth() ||
      (now.getUTCMonth() === dob.getUTCMonth() &&
        now.getUTCDate() < dob.getUTCDate())
        ? 1
        : 0);
  }
  const range = (program.age_range_text || "")
    .toLowerCase()
    .replace(/^ages?\s*/, "")
    .trim();
  const bounds =
    range.match(/^(\d+)\s*[-–]\s*(\d+)$/) || range.match(/^(\d+)\s*(\+)?$/);
  const gender = (student.gender || "").toLowerCase();
  for (const t of active.filter((t) => ids.has(t.id))) {
    const ownAge = t.age_min != null || t.age_max != null;
    const min = ownAge ? t.age_min : bounds ? Number(bounds[1]) : null;
    const max = ownAge
      ? t.age_max
      : bounds
        ? bounds[2] === "+"
          ? null
          : Number(bounds[2] || bounds[1])
        : null;
    if (
      (min != null && (age == null || age < min)) ||
      (max != null && (age == null || age > max))
    )
      throw Error(
        `${student.full_name?.trim() || "The student"} ${age == null ? "has no recorded age" : `is recorded as age ${age}`}; ${t.name} requires ${min != null && max != null ? `ages ${min}–${max}` : min != null ? `age ${min}+` : `age ${max} or younger`}. Review the student profile before changing the schedule.`,
      );
    const audience = (
      t.gender_override && t.gender_override !== "all"
        ? t.gender_override
        : program.audience_gender || ""
    )
      .trim()
      .toLowerCase();
    if (
      ["brothers", "brothers only", "boys", "male"].includes(audience) &&
      !["male", "boy", "man"].includes(gender)
    )
      throw Error(
        `The student does not meet the audience requirement for ${t.name}.`,
      );
    if (
      ["sisters", "sisters only", "girls", "female"].includes(audience) &&
      !["female", "girl", "woman"].includes(gender)
    )
      throw Error(
        `The student does not meet the audience requirement for ${t.name}.`,
      );
  }
}

export function scheduleChangeTiming(
  effectiveAt: string,
  requiresAcceptance: boolean,
  now = Date.now(),
) {
  const at = Date.parse(effectiveAt);
  if (!Number.isFinite(at) || at < now - 30_000)
    throw Error(
      "The start date has passed. Ask the teacher to review this change.",
    );
  if (requiresAcceptance && at < now + 5 * 60_000)
    throw Error(
      "Allow time for the family to accept before the change starts.",
    );
  return new Date(at).toISOString();
}
