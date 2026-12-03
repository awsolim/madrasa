import { createSupabaseBrowserClient } from "@/lib/supabase/client";

export type MosqueRole = "admin" | "teacher" | "parent" | "student";

export type UserAccess = {
  resolutionError?: string;
  profileId: string | null;
  accountType: string | null;
  mosqueRoles: MosqueRole[];
  teacherApprovalStatus: string | null;
  isMosqueAdmin: boolean;
  isTeacher: boolean;
  isStudent: boolean;
  isParent: boolean;
};

export const emptyUserAccess: UserAccess = {
  profileId: null,
  accountType: null,
  mosqueRoles: [],
  teacherApprovalStatus: null,
  isMosqueAdmin: false,
  isTeacher: false,
  isStudent: false,
  isParent: false,
};

export async function loadUserAccessByMosqueSlug(slug: string): Promise<UserAccess> {
  const supabase = createSupabaseBrowserClient();
  const {
    data: { session }, error: sessionError,
  } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;

  if (!session?.user.id) {
    return emptyUserAccess;
  }

  const [{ data: mosque, error: mosqueError }, { data: profile, error: profileError }] = await Promise.all([
    supabase.from("mosques").select("id").eq("slug", slug).maybeSingle(),
    supabase.from("profiles").select("id, account_type").eq("id", session.user.id).maybeSingle(),
  ]);
  if (mosqueError || profileError) throw mosqueError || profileError;
  if (!mosque) throw new Error("Account details are not available yet.");

  const accountType = profile?.account_type ?? readMetadataAccountType(session.user.user_metadata);

  const membershipRows = mosque?.id
    ? await supabase
        .from("mosque_memberships")
        .select("role, status, teacher_approval_status")
        .eq("mosque_id", mosque.id)
        .eq("profile_id", session.user.id)
    : { data: [], error: null };
  if (membershipRows.error) throw membershipRows.error;

  const activeVerifiedRows = (membershipRows.data ?? []).filter((row) => row.status === "active");
  const mosqueRoles = activeVerifiedRows.map((row) => row.role).filter(isMosqueRole);
  const allMosqueRoles = Array.from(new Set(mosqueRoles));
  const teacherApprovalStatus =
    (membershipRows.data ?? []).find((row) => row.role === "teacher")?.teacher_approval_status ?? null;
  const normalizedAccountType = accountType?.toLowerCase() ?? null;

  return {
    profileId: session.user.id,
    accountType,
    mosqueRoles: allMosqueRoles,
    teacherApprovalStatus,
    isMosqueAdmin: normalizedAccountType === "admin" && allMosqueRoles.includes("admin"),
    isTeacher: normalizedAccountType === "teacher" && allMosqueRoles.includes("teacher"),
    isStudent: normalizedAccountType === "student" && allMosqueRoles.includes("student"),
    isParent: normalizedAccountType === "parent" && allMosqueRoles.includes("parent"),
  };
}

export function getDefaultLandingHref(slug: string, access: UserAccess) {
  const accountType = access.accountType?.toLowerCase() ?? null;

  if (accountType === "student" || accountType === "parent") {
    return `/m/${slug}/portal/classes`;
  }

  if (access.isMosqueAdmin) {
    return `/m/${slug}/admin/programs`;
  }

  if (access.isTeacher) {
    return `/m/${slug}/teacher/classes`;
  }

  return `/m/${slug}/portal/classes`;
}

export function getClassesLandingHref(slug: string, access: UserAccess) {
  if (access.isMosqueAdmin) {
    return `/m/${slug}/admin/programs`;
  }
  if (access.isTeacher) {
    return `/m/${slug}/teacher/classes`;
  }
  return `/m/${slug}/portal/classes`;
}

export function safeReturnTo(value: string | string[] | undefined, slug: string) {
  const returnTo = Array.isArray(value) ? value[0] : value;
  if (!returnTo) {
    return undefined;
  }

  const exactPaths = [`/m/${slug}`, `/m/${slug}/account`, `/m/${slug}/schedule`, `/m/${slug}/inbox`, `/m/${slug}/explore`];
  const allowedPrefixes = [`/m/${slug}/admin/`, `/m/${slug}/teacher/`, `/m/${slug}/portal/`, `/m/${slug}/programs`, `/m/${slug}/registration/`];
  if (exactPaths.includes(returnTo)) {
    return returnTo;
  }
  return allowedPrefixes.some((prefix) => returnTo === prefix.slice(0, -1) || returnTo.startsWith(prefix)) ? returnTo : undefined;
}

export function getAccountLabel(access: UserAccess) {
  if (!access.profileId) {
    return "Not signed in";
  }

  const accountType = access.accountType?.toLowerCase() ?? null;

  if (accountType === "parent") {
    return "Parent Account";
  }

  if (accountType === "student") {
    return "Student Account";
  }

  if (access.isMosqueAdmin) {
    return "Admin Account";
  }

  if (access.isTeacher) {
    return "Teacher Account";
  }

  if (access.isParent) {
    return "Parent Account";
  }

  if (access.isStudent) {
    return "Student Account";
  }

  return "Account";
}

function readMetadataAccountType(metadata: unknown) {
  if (!metadata || typeof metadata !== "object" || !("account_type" in metadata)) {
    return null;
  }

  const accountType = metadata.account_type;
  return typeof accountType === "string" ? accountType : null;
}

function isMosqueRole(role: string): role is MosqueRole {
  return role === "admin" || role === "teacher" || role === "parent" || role === "student";
}
