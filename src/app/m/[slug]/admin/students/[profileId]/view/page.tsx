import { AdminSupportView } from "@/components/data/admin-support-view";

export const metadata = { robots: { index: false, follow: false } };

export default async function Page({ params }: { params: Promise<{ slug: string; profileId: string }> }) {
  const { slug, profileId } = await params;
  return <AdminSupportView slug={slug} profileId={profileId} />;
}
