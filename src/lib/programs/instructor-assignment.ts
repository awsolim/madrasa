export const instructorPermissionFields = [
  ["can_view_student_records", "View student records"],
  ["can_manage_enrollments", "Manage enrollments"],
  ["can_view_applications", "View applications"],
  ["can_decide_applications", "Accept or decline applications"],
  ["can_edit_class", "Edit class details and pricing"],
  ["can_manage_finances", "Manage finances"],
  ["can_announce", "Send announcements"],
  ["can_send_direct_invitations", "Invite students"],
] as const;

export type AssignmentPermissions = Record<(typeof instructorPermissionFields)[number][0], boolean>;

export function assignmentPermissions(enabled: boolean): AssignmentPermissions {
  return Object.fromEntries(instructorPermissionFields.map(([key]) => [key, enabled])) as AssignmentPermissions;
}

export function parseAssignmentPermissions(value: unknown): AssignmentPermissions {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Choose instructor permissions.");
  const input = value as Record<string, unknown>;
  if (Object.keys(input).length !== instructorPermissionFields.length || instructorPermissionFields.some(([key]) => typeof input[key] !== "boolean")) {
    throw new Error("Invalid instructor permissions.");
  }
  if (input.can_decide_applications && !input.can_view_applications) throw new Error("Accepting applications also requires viewing applications.");
  return Object.fromEntries(instructorPermissionFields.map(([key]) => [key, input[key]])) as AssignmentPermissions;
}
