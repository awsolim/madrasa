import { PageTitleBar } from "@/components/layout/page-title-bar";
import { FamilyClassPayments } from "@/components/data/family-class-payments";

export default async function Page({ params }: { params: Promise<{ slug: string; programId: string }> }) {
  const { slug, programId } = await params;
  return <><PageTitleBar title="Payments" backHref={`/m/${slug}/portal/classes/${programId}`} backLabel="Class" tone="teal" /><div className="relative z-10 -mt-[172px] min-h-[40vh] rounded-t-[28px] bg-[var(--workspace)]"><FamilyClassPayments programId={programId} /></div></>;
}
