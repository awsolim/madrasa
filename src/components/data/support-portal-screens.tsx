"use client";
import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { AppChrome } from "@/components/layout/page-shell";
import { PortalClassesPage, PortalProgramDetailPage, PortalScheduleOptionsPage, PortalWithdrawalRequestPage, PortalFamilyPage, RegistrationConfirmationPage } from "@/components/pages/portal-pages";
import { PublicProgramDetailPage, ProgramApplyPage } from "@/components/pages/public-pages";
import { FamilyPaymentsPage } from "@/components/pages/family-payments-page";
import { OAuthProfileCompletion } from "@/components/auth/oauth-profile-completion";
import { isSupportMutation } from "@/lib/support-view/portal-actions";
import { isSupportPortalPath, supportPortalHref } from "@/lib/support-view/portal-runtime";
import { navigationEntryState } from "@/lib/navigation-origin";
import { getCachedSessionSnapshot } from "@/lib/client-cache";
import { TeacherClassesPage, TeacherDashboardPage, TeacherAccountPage, TeacherStudentsPage, TeacherProgramApplicationsPage, TeacherProgramFinancesPage, TeacherSchedulePage, TeacherInstructorsPage, TeacherAnnouncementPage, TeacherInboxPage } from "@/components/pages/teacher-pages";

export function SupportTeacherScreens({slug}:{slug:string}) { return <SupportPortalScreens slug={slug} teacher />; }
export function SupportPortalScreens({ slug, teacher = false }: { slug: string; teacher?: boolean }) {
  const query = useSearchParams();
  const path = query.get("path") || `/m/${slug}/${teacher ? "teacher" : "portal"}/classes`;
  useEffect(() => {
    function disableActions() {
      document.querySelectorAll<HTMLButtonElement>("button").forEach(button => {
        if (!isSupportMutation(button.getAttribute("aria-label") || button.textContent || "")) return;
        button.disabled = true; button.title = "Unavailable in read-only account view";
        button.style.opacity = "0.5";
      });
      document.querySelectorAll<HTMLInputElement>("input[type=file]").forEach(input => { input.disabled = true; });
    }
    function click(event: MouseEvent) {
      const link = (event.target as Element)?.closest<HTMLAnchorElement>("a");
      if (!link) return;
      const url = new URL(link.href,window.location.href);
      event.preventDefault(); event.stopImmediatePropagation();
      const destination = url.searchParams.get("path") || url.pathname;
      if (url.origin !== window.location.origin || !isSupportPortalPath(destination,slug)) return;
      const params = new URLSearchParams(url.search); params.delete("path");
      const target = `${destination}${params.size ? `?${params}` : ""}`;
      const from = new URLSearchParams(window.location.search).get("path") || `/m/${slug}/portal/classes`;
      const sourceParams = new URLSearchParams(window.location.search); sourceParams.delete("path");
      const origin = `${from}${sourceParams.size ? `?${sourceParams}` : ""}`;
      window.history.pushState(navigationEntryState(target,origin,getCachedSessionSnapshot()?.user.id ?? "guest"),"",supportPortalHref(window.location.pathname,target));
      window.scrollTo(0,0);
    }
    const preventSubmit = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation(); };
    const observer = new MutationObserver(disableActions);
    observer.observe(document.body,{ childList: true, subtree: true });
    disableActions();
    document.addEventListener("click",click,true);
    document.addEventListener("submit",preventSubmit,true);
    return () => { observer.disconnect(); document.removeEventListener("click",click,true); document.removeEventListener("submit",preventSubmit,true); };
  },[slug]);

  const prefix = `/m/${slug}`;
  if(teacher) {
    const classPath=path.match(new RegExp(`^${prefix}/teacher/classes/([^/]+)/(students|applications|finances|schedule|instructors|announcement)$`));
    let page=<TeacherClassesPage slug={slug} />;
    if(classPath) {
      const programId=classPath[1];
      page=classPath[2]==="students"?<TeacherStudentsPage slug={slug} programId={programId} />
        :classPath[2]==="applications"?<TeacherProgramApplicationsPage slug={slug} programId={programId} />
        :classPath[2]==="finances"?<TeacherProgramFinancesPage slug={slug} programId={programId} />
        :classPath[2]==="schedule"?<TeacherSchedulePage slug={slug} programId={programId} />
        :classPath[2]==="instructors"?<TeacherInstructorsPage slug={slug} programId={programId} />
        :<TeacherAnnouncementPage slug={slug} programId={programId} />;
    } else if(path===`${prefix}/teacher`) page=<TeacherDashboardPage slug={slug} />;
    else if(path===`${prefix}/teacher/account`) page=<TeacherAccountPage slug={slug} />;
    else if(path===`${prefix}/teacher/inbox`) page=<TeacherInboxPage slug={slug} />;
    return <AppChrome slug={slug} section="teacher">{page}</AppChrome>;
  }
  const program = path.match(new RegExp(`^${prefix}/portal/classes/([^/]+)(?:/(payments|schedule|withdrawal))?$`));
  const publicProgram = path.match(new RegExp(`^${prefix}/programs/([^/]+)(/apply)?$`));
  const request = path.match(new RegExp(`^${prefix}/registration/([^/]+)$`));
  if (request) return <RegistrationConfirmationPage slug={slug} requestId={request[1]} />;
  let page = <PortalClassesPage slug={slug} />;
  if (program) {
    const programId = program[1];
    page = program[2] === "payments" ? <FamilyPaymentsPage slug={slug} programId={programId} />
      : program[2] === "schedule" ? <PortalScheduleOptionsPage slug={slug} programId={programId} />
      : program[2] === "withdrawal" ? <PortalWithdrawalRequestPage slug={slug} programId={programId} />
      : <PortalProgramDetailPage slug={slug} programId={programId} />;
  } else if (publicProgram) page = publicProgram[2] ? <ProgramApplyPage slug={slug} programId={publicProgram[1]} /> : <PublicProgramDetailPage slug={slug} programId={publicProgram[1]} />;
  else if (path === `${prefix}/portal/family`) page = <PortalFamilyPage slug={slug} />;
  else if (path === `${prefix}/auth/complete-profile`) page = <OAuthProfileCompletion slug={slug} />;
  return <AppChrome slug={slug} section="portal">{page}</AppChrome>;
}
