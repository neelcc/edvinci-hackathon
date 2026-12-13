import { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  Outlet,
  useLocation,
} from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { auth } from "./features/auth/client";
import Shell from "./Shell";
import Home from "./features/home/Home";
import "@fontsource-variable/geist";
import "./styles.css";
const Recall = lazy(() => import("./features/recall/Recall"));
const Practice = lazy(() => import("./features/practice/Practice"));
const Auth = lazy(() => import("./features/auth/Auth")),
  Documents = lazy(() => import("./features/documents/Documents")),
  Learn = lazy(() => import("./features/learn/Learn"));
function Account() {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: 1, staleTime: 15000 } },
      }),
  );
  useEffect(() => () => client.clear(), [client]);
  return (
    <QueryClientProvider client={client}>
      <Shell>
        <Outlet />
      </Shell>
    </QueryClientProvider>
  );
}
function Protected() {
  const { data, isPending, error, refetch } = auth.useSession();
  useEffect(() => {
    const refresh = () => {
      void refetch();
    };
    window.addEventListener("session-expired", refresh);
    return () => window.removeEventListener("session-expired", refresh);
  }, [refetch]);
  if (isPending) return <p className="loading">Opening workspace…</p>;
  if (error)
    return (
      <div className="loading" role="alert">
        Could not load your session.{" "}
        <button onClick={() => void refetch()}>Retry</button>
      </div>
    );
  if (!data) return <Navigate to="/sign-in" replace />;
  if (!data.user.emailVerified)
    return <Navigate to="/verify" replace state={{ email: data.user.email }} />;
  return <Account key={data.user.id} />;
}
function App() {
  const { pathname } = useLocation();
  return (
    <Suspense fallback={<p className="loading">Loading workspace…</p>}>
      <Routes>
        {["sign-in", "sign-up", "verify", "verified"].map((path) => (
          <Route key={path} path={path} element={<Auth key={pathname} />} />
        ))}
        <Route element={<Protected />}>
          <Route index element={<Home />} />
          <Route
            path="documents"
            element={<Navigate to="/learn/documents" replace />}
          />
          <Route path="learn/documents" element={<Documents />} />
          <Route path="learn" element={<Learn />} />
          <Route
            path="learn/chat/:documentId/:conversationId?"
            element={<Learn />}
          />
          <Route path="practice/*" element={<Practice />} />
          <Route path="recall/*" element={<Recall />} />
          {["courses", "courses/active", "courses/completed", "progress"].map(
            (path) => (
              <Route key={path} path={path} element={<div />} />
            ),
          )}
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
createRoot(document.getElementById("root")!).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>,
);
