import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { endEnrollmentResponse } from "@/lib/programs/end-enrollment";
export const runtime = "nodejs";
export const maxDuration = 60;
export async function POST(request:Request,{params}:{params:Promise<{programId:string;studentId:string}>}) {
  const {programId,studentId}=await params;
  const token=request.headers.get("authorization")?.replace(/^Bearer /,"");
  if(!token)return Response.json({error:"Sign in required."},{status:401});
  const db=createSupabaseServiceClient();
  const {data:{user},error}=await db.auth.getUser(token);
  if(error||!user)return Response.json({error:"Sign in required."},{status:401});
  let body;try{body=await request.json();}catch{return Response.json({error:"Invalid request."},{status:400});}
  return endEnrollmentResponse(db,user.id,programId,studentId,body);
}
