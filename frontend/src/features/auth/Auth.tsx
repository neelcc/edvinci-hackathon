import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { ArrowRight, MailCheck, Snowflake } from "lucide-react";
import { auth, verificationURL } from "./client";
import { Button } from "@/components/ui/button";
import { errorText } from "@/lib/api";
const fields = z.object({
  name: z.string().trim(),
  email: z.email(),
  password: z.string().min(1, "Enter your password."),
});
export default function Auth() {
  const { pathname, search, state } = useLocation(),
    nav = useNavigate();
  const signup = pathname === "/sign-up",
    check = pathname === "/verify" || pathname === "/verified";
  const session = auth.useSession();
  const form = useForm<z.infer<typeof fields>>({
    resolver: zodResolver(
      signup
        ? fields.extend({
            name: z.string().trim().min(1, "Enter your name."),
            password: z.string().min(8).max(128),
          })
        : fields,
    ),
    defaultValues: {
      name: "",
      email:
        session.data?.user.email ??
        (typeof state?.email === "string" ? state.email : ""),
      password: "",
    },
  });
  const [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  const failed = new URLSearchParams(search).has("error");
  const verified = !!session.data?.user.emailVerified;
  useEffect(() => {
    if (pathname === "/verified" && verified && !failed) {
      const timer = setTimeout(() => nav("/", { replace: true }), 1200);
      return () => clearTimeout(timer);
    }
  }, [pathname, verified, failed, nav]);
  async function action(fn: () => Promise<void>) {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  if (verified && pathname !== "/verified") return <Navigate to="/" replace />;
  const success = pathname === "/verified" && verified && !failed;
  return (
    <main className="auth-page">
      <div className="wordmark">
        <Snowflake /> SnowCode
      </div>
      <section className="auth-card">
        {check ? (
          <>
            <MailCheck className="feature-icon" />
            <h1>
              {success
                ? "Email verified"
                : failed
                  ? "Verification link failed"
                  : "Verify your email"}
            </h1>
            <p>
              {success
                ? "Opening your workspace…"
                : failed
                  ? "Request a fresh link to verify your address."
                  : "Open the verification link in your inbox to enter your workspace."}
            </p>
            {!success && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void action(async () => {
                    const email = form.getValues("email");
                    const result = await auth.sendVerificationEmail({
                      email,
                      callbackURL: verificationURL,
                    });
                    if (result.error) throw Error(result.error.message);
                    setNotice(
                      "Verification email requested. Check your inbox.",
                    );
                  });
                }}
              >
                <label>
                  Email address
                  <input
                    type="email"
                    required
                    defaultValue={session.data?.user.email}
                    {...form.register("email")}
                  />
                </label>
                <Button disabled={busy}>Resend verification email</Button>
              </form>
            )}
            <Link to="/sign-in">Back to sign in</Link>
          </>
        ) : (
          <>
            <h1>{signup ? "Create your account" : "Welcome back"}</h1>
            <p>
              {signup
                ? "Create a SnowCode learning workspace."
                : "Sign in to your SnowCode workspace."}
            </p>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                void action(async () => {
                  const r = await auth.signIn.social({
                    provider: "google",
                    callbackURL: location.origin + "/",
                    errorCallbackURL: location.origin + "/sign-in?error=google",
                  });
                  if (r.error) throw Error(r.error.message);
                })
              }
            >
              Continue with Google
            </Button>
            <div className="divider">or</div>
            <form
              onSubmit={form.handleSubmit((values) =>
                action(async () => {
                  const r = signup
                    ? await auth.signUp.email({
                        ...values,
                        callbackURL: verificationURL,
                      })
                    : await auth.signIn.email({
                        email: values.email,
                        password: values.password,
                      });
                  if (r.error) throw Error(r.error.message);
                  nav(signup || !r.data.user.emailVerified ? "/verify" : "/", {
                    state: { email: values.email },
                    replace: true,
                  });
                }),
              )}
            >
              {(["name", "email", "password"] as const)
                .filter((k) => signup || k !== "name")
                .map((k) => (
                  <label key={k}>
                    {k === "name"
                      ? "Full name"
                      : k === "email"
                        ? "Email address"
                        : "Password"}
                    <input
                      type={k === "name" ? "text" : k}
                      autoComplete={
                        k === "password"
                          ? signup
                            ? "new-password"
                            : "current-password"
                          : k
                      }
                      {...form.register(k)}
                      aria-invalid={!!form.formState.errors[k]}
                    />
                    {form.formState.errors[k] && (
                      <small role="alert">
                        {form.formState.errors[k]?.message}
                      </small>
                    )}
                  </label>
                ))}
              <Button disabled={busy}>
                {signup ? "Create account" : "Sign in"}
                <ArrowRight size={15} />
              </Button>
            </form>
            <footer>
              {signup ? "Already have an account?" : "New to SnowCode?"}{" "}
              <Link to={signup ? "/sign-in" : "/sign-up"}>
                {signup ? "Sign in" : "Create account"}
              </Link>
            </footer>
          </>
        )}
        {(error || (!check && failed)) && (
          <p role="alert">
            {error || "Google sign-in could not be completed."}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
      </section>
    </main>
  );
}
