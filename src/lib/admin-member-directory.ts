import { isCurrentEnrollmentStatus } from "@/lib/programs/enrollment-status";

export type MemberRoleFilter = "all" | "student" | "parent" | "teacher" | "admin";
export type MemberActivityFilter = "all" | "accounts" | "active7" | "active30" | "unrecorded";
type Identity = { id: string; full_name?: string | null; email?: string | null; phone_number?: string | null; account_type?: string | null };
type EnrollmentContext = { enrollment: { status: string | null }; program: { id: string; title: string } | null };
export type SearchableMember = {
  profile_id: string; role: string; profile?: Identity | null; parentProfile?: Identity | null; childProfiles?: Identity[];
  enrollmentContexts?: EnrollmentContext[];
  teacherClassContexts?: Array<{ program: { id: string; title: string } | null }>;
};
export type MemberActivity = { hasAccount: boolean; lastActiveAt: string | null };
const normalize = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}@.]+/gu, " ").trim();
const identityTerms = (profile?: Identity | null) => profile ? [profile.full_name, profile.email, profile.phone_number, profile.phone_number?.replace(/\D/g, "")] : [];

export function memberRoleMatches(member: SearchableMember, role: MemberRoleFilter) {
  return role === "all" || (role === "student" ? member.role === "student" || member.role === "parent" && Boolean(member.enrollmentContexts?.length) : member.role === role);
}

export function memberClasses(member: SearchableMember, members: SearchableMember[]) {
  const family = [member, ...members.filter(row => member.childProfiles?.some(child => child.id === row.profile_id))];
  const classes = new Map<string, { id: string; title: string }>();
  for (const person of family) {
    for (const context of person.enrollmentContexts ?? []) if (context.program && isCurrentEnrollmentStatus(context.enrollment.status)) classes.set(context.program.id, context.program);
    for (const context of person.teacherClassContexts ?? []) if (context.program) classes.set(context.program.id, context.program);
  }
  return [...classes.values()];
}

export function filterAdminMembers<T extends SearchableMember>(members: T[], options: { role: MemberRoleFilter; search: string; classId: string; activity: MemberActivityFilter; activityById: Record<string, MemberActivity>; now?: number }) {
  const tokens = normalize(options.search).split(/\s+/).filter(Boolean);
  const unique = new Map<string, T>();
  for (const member of members) {
    if (!memberRoleMatches(member, options.role)) continue;
    const previous = unique.get(member.profile_id);
    if (!previous || member.profile?.account_type === member.role && previous.profile?.account_type !== previous.role) unique.set(member.profile_id, member);
  }
  return [...unique.values()].filter(member => {
    const classes = memberClasses(member, members);
    if (options.classId !== "all" && !classes.some(program => program.id === options.classId)) return false;
    const haystack = normalize([...identityTerms(member.profile), ...identityTerms(member.parentProfile), ...(member.childProfiles ?? []).flatMap(identityTerms), ...classes.map(program => program.title)].filter(Boolean).join(" "));
    if (!tokens.every(token => haystack.includes(token))) return false;
    const activity = options.activityById[member.profile_id];
    if (options.activity === "accounts") return activity?.hasAccount === true;
    if (options.activity === "unrecorded") return activity?.hasAccount === true && !activity.lastActiveAt;
    if (options.activity === "active7" || options.activity === "active30") {
      if (!activity?.lastActiveAt) return false;
      const age = (options.now ?? Date.now()) - Date.parse(activity.lastActiveAt);
      return age >= 0 && age < (options.activity === "active7" ? 7 : 30) * 86400000;
    }
    return true;
  }).sort((a, b) => (a.profile?.full_name || a.profile?.email || "Unnamed member").localeCompare(b.profile?.full_name || b.profile?.email || "Unnamed member", "en", { sensitivity: "base", numeric: true }));
}
