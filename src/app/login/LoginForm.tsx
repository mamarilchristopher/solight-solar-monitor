"use client";
import { useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/browser";

export function LoginForm() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [err, setErr] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setState("sending");
    const { error } = await supabaseBrowser().auth.signInWithOtp({
      email: email.trim(),
      options: { shouldCreateUser: false, emailRedirectTo: `${window.location.origin}/auth/callback` },
    });
    if (error) {
      setErr(/signups not allowed|not found/i.test(error.message) ? "This email has no SoLight account yet. Ask SoLight to invite you." : error.message);
      setState("error");
    } else setState("sent");
  }

  if (state === "sent") {
    return <p className="msg ok">Check your inbox. We sent a sign-in link to <b>{email}</b>. It works once and expires in 1 hour.</p>;
  }
  return (
    <form className="form" onSubmit={submit}>
      <label>
        Email
        <input type="email" required autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
      </label>
      {state === "error" && <p className="msg err">{err}</p>}
      <button className="btn" type="submit" disabled={state === "sending"}>{state === "sending" ? "Sending…" : "Email me a sign-in link"}</button>
    </form>
  );
}
