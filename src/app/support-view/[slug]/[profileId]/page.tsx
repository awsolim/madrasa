import { SupportPortalFrame } from "@/components/data/support-portal-frame";
export const metadata = { robots: { index: false, follow: false } };
export default async function Page({ params }: { params: Promise<{ slug: string; profileId: string }> }) {
  const { slug, profileId } = await params;
  return <SupportPortalFrame slug={slug} profileId={profileId} />;
}
