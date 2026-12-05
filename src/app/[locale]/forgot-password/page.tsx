"use client";

import { useState } from "react";
import Image from "next/image";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { useLocale } from "next-intl";
import { Link } from "@/i18n/navigation";
import { createClient } from "@/utils/supabase/client";

export default function ForgotPasswordPage() {
  const locale = useLocale();
  const supabase = createClient();
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setSuccess("");

    const normalizedEmail = email.trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(normalizedEmail)) {
      setError("Enter a valid email address.");
      return;
    }

    setLoading(true);
    try {
      const redirectOrigin = process.env.NODE_ENV === "production"
        ? "https://seva-sansaar.vercel.app"
        : window.location.origin;
      const redirectTo = new URL(`/${locale}/reset-password`, redirectOrigin).toString();
      const { error: requestError } = await supabase.auth.resetPasswordForEmail(normalizedEmail, { redirectTo });

      if (requestError) {
        console.error("[forgot-password] Supabase recovery request failed:", requestError);
        setError(/failed to fetch|network|fetch/i.test(requestError.message)
          ? "Could not reach the account service. Check your connection and try again."
          : requestError.message);
        return;
      }

      setSuccess("If an account exists for this email, Supabase will send a password recovery link. Check your inbox and spam folder.");
    } catch (requestError) {
      console.error("[forgot-password] Supabase recovery request failed:", requestError);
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
          <h1 className="text-3xl font-black text-white">Reset your password</h1>
          <p className="mt-3 text-sm text-white/60">Enter the email address linked to your account.</p>
        </header>

        <form className="space-y-5" onSubmit={handleSubmit} noValidate>
          <label className="block">
            <span className="mb-2 block text-xs font-semibold text-white/70">Email address</span>
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
              required
              className="w-full border-b border-white/20 bg-transparent px-1 py-3 text-sm text-white outline-none placeholder:text-white/30 focus:border-white/70"
            />
          </label>

          {error && <Feedback tone="error" text={error} />}
          {success && <Feedback tone="success" text={success} />}

          <button
            type="submit"
            disabled={loading}
            className="flex h-13 min-h-13 w-full items-center justify-center gap-2 rounded-full bg-white px-5 py-3 text-xs font-black uppercase tracking-widest text-black transition hover:bg-white/85 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? <><Loader2 size={16} className="animate-spin" /> Sending link…</> : "Send recovery link"}
          </button>
        </form>

        <p className="mt-7 text-center text-sm text-white/60">
          Remembered it? <Link href="/login" className="font-semibold text-white underline underline-offset-4">Back to login</Link>
        </p>
      </section>
    </main>
  );
}

function Feedback({ tone, text }: { tone: "error" | "success"; text: string }) {
  const isError = tone === "error";
  return (
    <div role={isError ? "alert" : "status"} className={`flex items-start gap-2 rounded-xl px-3 py-3 text-xs leading-5 ${isError ? "bg-rose-500/15 text-rose-200" : "bg-emerald-500/15 text-emerald-200"}`}>
      {isError ? <AlertCircle size={16} className="mt-0.5 shrink-0" /> : <CheckCircle2 size={16} className="mt-0.5 shrink-0" />}
      <span>{text}</span>
    </div>
  );
}