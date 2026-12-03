export function instructorDepartureLabel(event: { departure_kind?: string | null; actor_display_name?: string | null }) {
  if(event.departure_kind === "removed")return `Removed by ${event.actor_display_name || "a director or administrator"}`;
  if(event.departure_kind === "resigned")return "Resigned";
  return "Left or was removed";
}
