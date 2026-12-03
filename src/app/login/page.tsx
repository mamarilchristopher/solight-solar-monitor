import { redirect } from "next/navigation";
import { Logo } from "@/components/ui";
import { isDemoMode } from "@/lib/env";
import { LoginForm } from "./LoginForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in · SoLight Solar Monitor" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (isDemoMode()) redirect("/");
  const { error } = await searchParams;
  return (
    <main className="center login">
      <div className="card" style={{ width: "100%", maxWidth: 420 }}>
        <div className="login-head">
          <span className="login-logo"><Logo /></span>
          <div>
            <h1>SoLight Solar Monitor</h1>
            <p className="sub">Life is SoLight with Solar.</p>
          </div>
        </div>
        {error && <p className="msg err">That sign-in link has expired or was already used. Request a new one below.</p>}
        <LoginForm />
        <p className="sub" style={{ marginTop: 16 }}>Access is by invitation. If you are a SoLight client and have not received an invite, message your SoLight project contact.</p>
      </div>
    </main>
  );
}
