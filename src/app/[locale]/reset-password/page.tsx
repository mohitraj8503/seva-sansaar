"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { createClient } from "@/utils/supabase/client";

const RECOVERY_MARKER = "seva-sansaar-password-recovery";

export default function ResetPasswordPage() {
  const supabase = createClient();
  const recoveryEventReceived = useRef(false);
  const [checking, setChecking] = useState(true);
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [invalidLink, setInvalidLink] = useState(false);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  useEffect(() => {
    let active = true;
    const query = new URLSearchParams(window.location.search);
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const callbackError = ["error", "error_code", "error_description"].some(
      (key) => query.has(key) || hash.has(key)
    );

    if (callbackError) {
      sessionStorage.removeItem(RECOVERY_MARKER);
      setInvalidLink(true);
      setChecking(false);
      return;
    }

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY" && session) {
        recoveryEventReceived.current = true;
        sessionStorage.setItem(RECOVERY_MARKER, "1");
        setRecoveryReady(true);
        setInvalidLink(false);
        setChecking(false);
      }
    });

    void supabase.auth.getSession().then(({ data, error: sessionError }) => {
      if (!active) return;
      const recoveryWasConfirmed = recoveryEventReceived.current || sessionStorage.getItem(RECOVERY_MARKER) === "1";
      if (sessionError || !data.session || !recoveryWasConfirmed) {
        sessionStorage.removeItem(RECOVERY_MARKER);
        setInvalidLink(true);
      } else {
        setRecoveryReady(true);
      }
      setChecking(false);
    }).catch((sessionError: unknown) => {
      console.error("[reset-password] Could not validate recovery session:", sessionError);
      if (!active) return;
      sessionStorage.removeItem(RECOVERY_MARKER);
      setInvalidLink(true);
      setChecking(false);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [supabase]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setSuccess("");

    if (!recoveryReady) {
      setInvalidLink(true);
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password)) {
      setError("Password must contain uppercase, lowercase, and a number.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setLoading(true);
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) {
        console.error("[reset-password] Supabase password update failed:", updateError);
        if (updateError.status === 401 || /session missing|expired|invalid.*token|token.*invalid|otp_expired/i.test(updateError.message)) {
          sessionStorage.removeItem(RECOVERY_MARKER);
          setRecoveryReady(false);
          setInvalidLink(true);
          setError("This recovery link is invalid or has expired. Request a new link to continue.");
        } else {
          setError(updateError.message);
        }
        return;
      }

      sessionStorage.removeItem(RECOVERY_MARKER);
      setSuccess("Your password has been updated. You can now sign in with your new password.");
      setPassword("");
      setConfirmPassword("");
    } catch (updateError) {
      console.error("[reset-password] Supabase password update failed:", updateError);
      setError("Could not reach the account service. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="relative flex min-h-screen w-full items-center justify-center p-6">
      <div className="absolute inset-0 z-0">
        <Image src="/login-bg.png" alt="" fill priority className="object-cover" />
        <div className="absolute inset-0 bg-black/60 backdrop-blur-[6px]" />
      </div>

      <section className="relative z-10 w-full max-w-sm rounded-[2.5rem] border border-white/10 bg-white/5 p-8 shadow-2xl backdrop-blur-3xl sm:p-10">
        <header className="mb-8 flex flex-col items-center text-center">
          <div className="relative mb-6 h-16 w-48">
            <Image src="/logo-horizontal.png" alt="Seva Sansaar" fill sizes="192px" className="object-contain" priority />
          </div>
          <h1 className="text-3xl font-black text-white">Choose a new password</h1>
          <p className="mt-3 text-sm text-white/60">Use at least 8 characters, including uppercase, lowercase, and a number.</p>
        </header>

        {checking ? (
          <p role="status" className="flex items-center justify-center gap-2 py-4 text-sm text-white/70"><Loader2 size={17} className="animate-spin" /> Validating recovery link…</p>
        ) : invalidLink && !recoveryReady ? (
          <div className="space-y-5 text-center">
            <Feedback tone="error" text={error || "This recovery link is invalid or has expired. Request a new link to continue."} />
            <Link href="/forgot-password" className="inline-flex min-h-12 w-full items-center justify-center rounded-full bg-white px-5 py-3 text-xs font-black uppercase tracking-widest text-black transition hover:bg-white/85">
              Request a new link
            </Link>
          </div>
        ) : success ? (
          <div className="space-y-5">
            <Feedback tone="success" text={success} />
            <Link href="/login" className="inline-flex min-h-12 w-full items-center justify-center rounded-full bg-white px-5 py-3 text-xs font-black uppercase tracking-widest text-black transition hover:bg-white/85">
              Back to login
            </Link>
          </div>
        ) : (
          <form className="space-y-5" onSubmit={handleSubmit} noValidate>
            <label className="block">
              <span className="mb-2 block text-xs font-semibold text-white/70">New password</span>
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="new-password"
                required
                className="w-full border-b border-white/20 bg-transparent px-1 py-3 text-sm text-white outline-none placeholder:text-white/30 focus:border-white/70"
              />
            </label>
            <label className="block">
              <span className="mb-2 block text-xs font-semibold text-white/70">Confirm new password</span>
              <input
                type="password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                autoComplete="new-password"
                required
                className="w-full border-b border-white/20 bg-transparent px-1 py-3 text-sm text-white outline-none placeholder:text-white/30 focus:border-white/70"
              />
            </label>

            {error && <Feedback tone="error" text={error} />}

            <button
              type="submit"
              disabled={loading}
              className="flex min-h-13 w-full items-center justify-center gap-2 rounded-full bg-white px-5 py-3 text-xs font-black uppercase tracking-widest text-black transition hover:bg-white/85 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loading ? <><Loader2 size={16} className="animate-spin" /> Updating…</> : "Update password"}
            </button>
          </form>
        )}

        {!success && !checking && !(invalidLink && !recoveryReady) && (
          <p className="mt-7 text-center text-sm text-white/60">
            <Link href="/login" className="font-semibold text-white underline underline-offset-4">Back to login</Link>
          </p>
        )}
      </section>
    </main>
  );
}

function Feedback({ tone, text }: { tone: "error" | "success"; text: string }) {
  const isError = tone === "error";
  return (
    <div role={isError ? "alert" : "status"} className={`flex items-start gap-2 rounded-xl px-3 py-3 text-left text-xs leading-5 ${isError ? "bg-rose-500/15 text-rose-200" : "bg-emerald-500/15 text-emerald-200"}`}>
      {isError ? <AlertCircle size={16} className="mt-0.5 shrink-0" /> : <CheckCircle2 size={16} className="mt-0.5 shrink-0" />}
      <span>{text}</span>
    </div>
  );
}