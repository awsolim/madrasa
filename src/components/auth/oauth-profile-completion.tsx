"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AuthFormSkeleton } from "@/components/data/data-loading";
import { FlatButton } from "@/components/ui/flat-button";
import { friendlyErrorMessage } from "@/lib/errors";
import { getDefaultLandingHref, loadUserAccessByMosqueSlug } from "@/lib/authz";
import { normalizePhoneNumber, phoneCountryCodes } from "@/lib/phone";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { clearUserScopedCaches } from "@/lib/client-cache";
import { browserHref } from "@/lib/navigation-paths";

type AccountType = "student" | "parent" | "teacher";

const accountTypes: Array<{ value: AccountType; label: string }> = [
  { value: "student", label: "Student" },
  { value: "parent", label: "Parent" },
  { value: "teacher", label: "Teacher" },
];

export function OAuthProfileCompletion({ slug, returnTo }: { slug: string; returnTo?: string }) {
  const router = useRouter();
  const [accountType, setAccountType] = useState<AccountType>("student");
  const [existingAccountType, setExistingAccountType] = useState<AccountType | null>(null);
  const [fullName, setFullName] = useState("");
  const [phoneCountryCode, setPhoneCountryCode] = useState("+1");
  const [phone, setPhone] = useState("");
  const [gender, setGender] = useState("");
  const [dateOfBirth, setDateOfBirth] = useState("");
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function loadSession() {
      const supabase = createSupabaseBrowserClient();
      const { data } = await supabase.auth.getSession();

      if (!data.session) {
        router.replace(`/m/${slug}/login`);
        return;
      }

      const metadata = data.session.user.user_metadata;
      const result = await supabase.from("profiles").select("account_type,full_name,phone_number,gender,date_of_birth").eq("id",data.session.user.id).maybeSingle();
      if(result.error)throw result.error;
      const profile=result.data;
      if(profile?.account_type === "admin" || profile?.account_type === "child") {
        router.replace(`/m/${slug}/account`);
        return;
      }
      if(profile?.account_type && ["student","parent","teacher"].includes(profile.account_type)) {
        setAccountType(profile.account_type as AccountType);
        setExistingAccountType(profile.account_type as AccountType);
      }
      setFullName(profile?.full_name || String(metadata.full_name ?? metadata.name ?? ""));
      setPhone(profile?.phone_number || "");
      const country=phoneCountryCodes.find(option=>profile?.phone_number?.startsWith(option.value));
      if(country)setPhoneCountryCode(country.value);
      setGender(profile?.gender || "");
      setDateOfBirth(profile?.date_of_birth || "");
      setEmail(data.session.user.email ?? "");
      setLoading(false);
    }

    loadSession().catch((loadError: unknown) => {
      setError(loadError instanceof Error ? loadError.message : "Could not load your profile.");
      setLoading(false);
    });
  }, [router, slug]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);

    const normalizedPhone = normalizePhoneNumber(phone, phoneCountryCode);
    if (normalizedPhone.error) {
      setSaving(false);
      setError(normalizedPhone.error);
      return;
    }

    if (!fullName.trim()) {
      setSaving(false);
      setError("Full name is required.");
      return;
    }

    if ((accountType === "student" || accountType === "parent") && (!gender || !dateOfBirth)) {
      setSaving(false);
      setError("Date of birth and gender are required.");
      return;
    }

    if (accountType === "student" && !isAtLeastAge(dateOfBirth, 13)) {
      setSaving(false);
      setError("Student accounts require the student to be 13 or older.");
      return;
    }

    if (accountType === "parent" && !isAtLeastAge(dateOfBirth, 18)) {
      setSaving(false);
      setError("Parent accounts require the parent to be 18 or older.");
      return;
    }

    const supabase = createSupabaseBrowserClient();
    const { error: rpcError } = await supabase.rpc("complete_oauth_profile", {
      signup_account_type: accountType,
      signup_full_name: fullName.trim(),
      signup_phone: normalizedPhone.value,
      signup_gender: accountType === "student" || accountType === "parent" ? gender : "",
      signup_date_of_birth: accountType === "student" || accountType === "parent" ? dateOfBirth : null,
      signup_mosque_slug: slug,
    });

    if (rpcError) {
      setSaving(false);
      setError(friendlyErrorMessage(rpcError, "Could not save your profile. Please try again."));
      return;
    }

    clearUserScopedCaches();
    const access = await loadUserAccessByMosqueSlug(slug).catch(() => null);
    if (!access) { setSaving(false); setError("Your profile was saved, but account access could not load. Please try again."); return; }
    const destination = returnTo ?? getDefaultLandingHref(slug, access);
    const target = accountType === "parent" && !existingAccountType
      ? `/m/${slug}/onboarding/family?returnTo=${encodeURIComponent(destination)}` : destination;
    // Reload chrome once after completion so cached role/contact data cannot
    // leave this returning user looking like an incomplete Google account.
    window.location.replace(browserHref(target,slug,window.location.hostname));
  }

  if (loading) {
    return <AuthFormSkeleton />;
  }

  return (
    <form onSubmit={submit} className="space-y-5 p-5 md:p-6">
      <div>
        <p className="text-xl font-semibold text-[#26323A]">Finish your profile</p>
        <p className="mt-1 text-sm text-[#6B747B]">{email ? `Signed in as ${email}.` : "Complete your account details."}</p>
      </div>

      <fieldset>
        <legend className="text-sm font-medium text-[#26323A]">Account type</legend>
        <div className={cn("mt-2 grid border border-[#D6DCE0]",existingAccountType?"grid-cols-1":"grid-cols-3")}>
          {accountTypes.filter(type=>!existingAccountType || type.value===existingAccountType).map((type) => (
            <button
              key={type.value}
              type="button"
              onClick={() => setAccountType(type.value)}
              className={cn(
                "min-h-11 border-r border-[#D6DCE0] px-2 text-sm last:border-r-0",
                accountType === type.value ? "bg-[#E7F3F8] text-[#2F8FB3]" : "bg-white text-[#26323A]",
              )}
            >
              {type.label}
            </button>
          ))}
        </div>
        {accountType === "teacher" ? (
          <p className="mt-2 border-l-4 border-[#DFAE3F] bg-[#FFF7E0] px-3 py-2 text-sm text-[#7A5416]">
            Teacher accounts start pending. You will not have teacher abilities until the organization approves you.
          </p>
        ) : null}
      </fieldset>

      <CompletionInput label="Full name" name="fullName" value={fullName} onChange={setFullName} autoComplete="name" required />
      <CompletionPhoneInput
        countryCode={phoneCountryCode}
        onCountryCodeChange={setPhoneCountryCode}
        phone={phone}
        onPhoneChange={setPhone}
      />

      {accountType === "student" || accountType === "parent" ? (
        <>
          <CompletionSelect
            label="Gender"
            name="gender"
            value={gender}
            onChange={setGender}
            options={[
              { value: "", label: "Select gender" },
              { value: "male", label: "Male" },
              { value: "female", label: "Female" },
            ]}
            required
          />
          <CompletionInput label="Date of birth" name="dateOfBirth" value={dateOfBirth} onChange={setDateOfBirth} type="date" autoComplete="bday" required />
        </>
      ) : null}

      {error ? <p className="border-l-4 border-[#E25241] bg-[#FDEDEA] px-3 py-2 text-sm text-[#9D2E23]">{error}</p> : null}

      <FlatButton variant="primary" className="w-full" disabled={saving}>
        {saving ? "Saving..." : "Continue"}
      </FlatButton>
    </form>
  );
}

function isAtLeastAge(dateValue: string, minimumAge: number) {
  if (!dateValue) {
    return false;
  }
  const birthDate = new Date(`${dateValue}T00:00:00`);
  if (Number.isNaN(birthDate.getTime())) {
    return false;
  }
  const today = new Date();
  let age = today.getFullYear() - birthDate.getFullYear();
  const monthDifference = today.getMonth() - birthDate.getMonth();
  if (monthDifference < 0 || (monthDifference === 0 && today.getDate() < birthDate.getDate())) {
    age -= 1;
  }
  return age >= minimumAge;
}

function CompletionPhoneInput({
  countryCode,
  onCountryCodeChange,
  phone,
  onPhoneChange,
}: {
  countryCode: string;
  onCountryCodeChange: (value: string) => void;
  phone: string;
  onPhoneChange: (value: string) => void;
}) {
  return (
    <label className="block">
      <span className="text-sm font-medium text-[#26323A]">Phone number</span>
      <div className="mt-1 grid grid-cols-[116px_minmax(0,1fr)]">
        <select
          name="phoneCountryCode"
          value={countryCode}
          onChange={(event) => onCountryCodeChange(event.target.value)}
          required
          className="h-11 border border-r-0 border-[#B9C3C8] bg-white px-2 text-sm text-[#26323A] outline-none focus:border-[#2F8FB3]"
        >
          {phoneCountryCodes.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <input
          name="phone"
          type="tel"
          value={phone}
          onChange={(event) => onPhoneChange(event.target.value)}
          autoComplete="tel-national"
          required
          inputMode="tel"
          placeholder={countryCode === "+1" ? "780 555 1234" : "Phone number"}
          className="h-11 w-full border border-[#B9C3C8] bg-white px-3 text-sm text-[#26323A] outline-none focus:border-[#2F8FB3]"
        />
      </div>
    </label>
  );
}

function CompletionSelect({
  label,
  name,
  value,
  onChange,
  options,
  required,
}: {
  label: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  required?: boolean;
}) {
  return (
    <label className="block">
      <span className="text-sm font-medium text-[#26323A]">{label}</span>
      <select
        name={name}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        required={required}
        className="mt-1 h-11 w-full border border-[#B9C3C8] bg-white px-3 text-sm text-[#26323A] outline-none focus:border-[#2F8FB3]"
      >
        {options.map((option) => (
          <option key={option.value || "empty"} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function CompletionInput({
  label,
  name,
  value,
  onChange,
  type = "text",
  autoComplete,
  required,
}: {
  label: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  autoComplete?: string;
  required?: boolean;
}) {
  return (
    <label className="block">
      <span className="text-sm font-medium text-[#26323A]">{label}</span>
      <input
        name={name}
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete={autoComplete}
        required={required}
        className="mt-1 h-11 w-full border border-[#B9C3C8] bg-white px-3 text-sm text-[#26323A] outline-none focus:border-[#2F8FB3]"
      />
    </label>
  );
}
