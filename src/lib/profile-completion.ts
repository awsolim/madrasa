import { normalizePhoneNumber } from "./phone";

export const enrollmentProfileFields = "account_type,full_name,phone_number,gender,date_of_birth";
export type EnrollmentProfile = {
  account_type: string | null; full_name: string | null; phone_number: string | null;
  gender: string | null; date_of_birth: string | null;
};

export function hasCompleteEnrollmentProfile(profile: EnrollmentProfile | null | undefined) {
  if (!profile || !["student", "parent"].includes(profile.account_type || "")) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(profile.date_of_birth || "")) return false;
  const birth=new Date(`${profile.date_of_birth}T00:00:00Z`),today=new Date();
  let age=today.getUTCFullYear()-birth.getUTCFullYear();
  if(today.getUTCMonth()<birth.getUTCMonth() || (today.getUTCMonth()===birth.getUTCMonth() && today.getUTCDate()<birth.getUTCDate()))age--;
  return Boolean(profile.full_name?.trim() && !normalizePhoneNumber(profile.phone_number || "").error
    && ["male", "female"].includes(profile.gender || "") && age >= (profile.account_type === "parent" ? 18 : 13));
}

export function needsFamilyProfileCompletion(profile: EnrollmentProfile | null | undefined) {
  return !["admin", "teacher", "child"].includes(profile?.account_type || "") && !hasCompleteEnrollmentProfile(profile);
}

export function completeProfileHref(slug: string, returnTo: string) {
  return `/m/${slug}/auth/complete-profile?returnTo=${encodeURIComponent(returnTo)}`;
}
