import type { StudentTimelineEvent } from "@/lib/student-timeline";

export function StudentActivityDetails({ event }: { event: StudentTimelineEvent }) {
  if (!event.details?.length) return null;
  return <dl className="mt-2 space-y-1 text-xs leading-5 text-[#52616A]">
    {event.details.map(detail => <div key={detail.label} className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-3">
      <dt>{detail.label}</dt><dd className="break-words font-medium text-[#26323A]">{detail.value}</dd>
    </div>)}
  </dl>;
}
