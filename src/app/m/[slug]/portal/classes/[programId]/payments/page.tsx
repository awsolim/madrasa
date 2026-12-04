import { FamilyPaymentsPage } from "@/components/pages/family-payments-page";

export default async function Page({ params }: { params: Promise<{ slug: string; programId: string }> }) {
  const { slug, programId } = await params;
  return <FamilyPaymentsPage slug={slug} programId={programId} />;
}
