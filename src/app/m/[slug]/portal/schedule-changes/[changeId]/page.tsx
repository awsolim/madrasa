import { FamilyScheduleChange } from "@/components/data/schedule-change";

export default async function Page({ params }: { params: Promise<{ slug: string; changeId: string }> }) {
  const { changeId, slug } = await params;
  return <FamilyScheduleChange changeId={changeId} slug={slug} />;
}
