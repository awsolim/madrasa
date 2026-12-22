import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { supportUuid } from "./uuid";
export { supportUuid } from "./uuid";

export class SupportAccessError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
export const supportHeaders = { "Cache-Control": "private, no-store", Vary: "Authorization", "X-Content-Type-Options": "nosniff" };

// The actor always remains the signed-in administrator. No target JWT, magic
// link, password reset, or session is ever created by this feature.
export async function authorizeSupportView(db: SupabaseClient<Database>, request: Request, slug: string, profileId: string) {
  const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  if (!token) throw new SupportAccessError("Sign in required.", 401);
  const { data: { user }, error } = await db.auth.getUser(token);
  if (error || !user) throw new SupportAccessError("Please sign in again.", 401);
  if (!supportUuid(profileId) || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) throw new SupportAccessError("Invalid account selection.", 400);
  const mosque = await db.from("mosques").select("id,name,slug").eq("slug", slug).maybeSingle();
  if (mosque.error) throw new Error("Could not verify the masjid.");
  if (!mosque.data) throw new SupportAccessError("Masjid not found.", 404);
  const admin = await db.from("mosque_memberships").select("id").eq("mosque_id", mosque.data.id).eq("profile_id", user.id).eq("role", "admin").eq("status", "active").maybeSingle();
  if (admin.error) throw new Error("Could not verify admin access.");
  if (!admin.data) throw new SupportAccessError("An active masjid administrator account is required.", 403);
  const verifiedAdmin=await db.rpc("has_mosque_role",{check_mosque_id:mosque.data.id,allowed_roles:["admin"],check_profile_id:user.id});
  if(verifiedAdmin.error) throw new Error("Could not verify admin access.");
  if(verifiedAdmin.data!==true) throw new SupportAccessError("An active masjid administrator account is required.",403);
  const [profile, membership] = await Promise.all([
    db.from("profiles").select("id,full_name,email,phone_number,account_type,date_of_birth,gender").eq("id", profileId).maybeSingle(),
    db.from("mosque_memberships").select("role").eq("mosque_id", mosque.data.id).eq("profile_id", profileId).eq("status", "active").in("role", ["parent", "student", "teacher"]),
  ]);
  if (profile.error || membership.error) throw new Error("Could not verify the selected account.");
  if (!profile.data || !["parent", "student", "teacher"].includes(profile.data.account_type ?? "") || !membership.data?.some(row => row.role === profile.data!.account_type)) {
    throw new SupportAccessError("Choose an active teacher, parent or adult student in this masjid. For a child, view their parent's account.", 403);
  }
  const childLink = await db.from("parent_child_links").select("id").eq("mosque_id",mosque.data.id).eq("child_profile_id",profileId).limit(1);
  if (childLink.error) throw new Error("Could not verify account ownership.");
  if (childLink.data?.length) throw new SupportAccessError("For a child, view their parent's account.",403);
  return { actorId: user.id, mosque: mosque.data, profile: profile.data };
}
