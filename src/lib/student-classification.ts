/** Linked children can have the legacy `student` profile type. */
export function isChildStudent(
  profile: { account_type?: string | null } | null | undefined,
  parent?: unknown,
) {
  return profile?.account_type === "child" || Boolean(parent);
}
