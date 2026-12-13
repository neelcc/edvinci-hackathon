import { AlertCircle, LoaderCircle } from "lucide-react";
import { motion } from "motion/react";
import { ApiError, errorText } from "@/lib/api";

export function Problem({
  error,
  retry,
}: {
  error: unknown;
  retry?: () => void;
}) {
  if (!error) return null;
  const hints: Record<number, string> = {
    400: "Check your selections.",
    401: "Sign in again to continue.",
    404: "Refresh your library or history.",
    409: "Check the document revision and assessment status.",
    422: "Try a different source or fewer questions.",
    500: "Check your history before trying again.",
    502: "Try again when the service is available.",
    504: "Try a shorter test.",
  };
  return (
    <div className="pr-error" role="alert">
      <AlertCircle size={16} />
      <div>
        {errorText(error)}{" "}
        {error instanceof ApiError ? (
          <>
            {hints[error.status]}{" "}
            {error.ref && <small>Reference {error.ref}</small>}
          </>
        ) : (
          "Check your connection."
        )}{" "}
        {retry && <button onClick={retry}>Retry</button>}
      </div>
    </div>
  );
}
export function Loading({ children }: { children: string }) {
  return (
    <div className="pr-loading" role="status">
      <LoaderCircle size={17} />
      {children}
    </div>
  );
}
export function Generating() {
  return (
    <div className="pr-wait" role="status">
      <Mascot />
      <h2>Putting your questions together…</h2>
      <p>
        Each question is checked against your source. This can take a few
        minutes.
      </p>
      <div className="pr-track">
        <span />
      </div>
    </div>
  );
}
export function Mascot() {
  return (
    <motion.svg
      aria-hidden="true"
      className="pr-mascot"
      viewBox="0 0 206 132"
      initial={{ y: 4 }}
      animate={{ y: 0 }}
      transition={{ duration: 0.45 }}
    >
      <ellipse cx="103" cy="118" rx="70" ry="6" fill="#dcd5ec" />
      <g
        fill="#fffdf6"
        stroke="#50435e"
        strokeWidth="2.4"
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <path fill="#ffa976" d="M136 106q32-5 38-36 27 51-38 44Z" />
        <path d="M161 96l8-1-2-7 9-1-6-6 4-11q8 15 3 28Z" />
        <path
          fill="#ffb486"
          d="M64 60Q53 39 63 16q14 1 27 18 15-4 29 0 14-17 28-18 8 22-2 44 18 43-41 45Q42 104 64 60Z"
        />
        <path
          d="M68 43q-3-11-1-17l14 12m47 0 14-12q2 6-1 17"
          fill="#f68b79"
          stroke="none"
        />
        <path
          d="M61 68Q87 57 104 75q18-18 44-7 7 32-44 35-52-2-43-35"
          stroke="none"
        />
        <g fill="#45374e" stroke="none">
          <ellipse cx="86" cy="60" rx="3.1" ry="4.4" />
          <ellipse cx="122" cy="60" rx="3.1" ry="4.4" />
          <path d="M99 72q5-3 10 0-5 9-10 0" />
        </g>
        <path d="M98 78q3 4 6 0 3 4 6 0" fill="none" />
        <path d="M73 69h6m50 0h6" stroke="#ef887e" strokeWidth="5" />
        <path
          d="M51 85q27-2 53 9 25-11 52-9l-8 30q-24-2-44 5-20-7-45-5Z"
          fill="#a79add"
        />
        <path d="M55 85v-5q24-1 49 12 24-13 49-12v5q-25 0-49 12-24-12-49-12Z" />
        <path d="M104 97v22" />
        <ellipse cx="57" cy="99" rx="9" ry="7" />
        <ellipse cx="151" cy="99" rx="9" ry="7" />
        <path
          fill="#ffd773"
          strokeWidth="1.6"
          d="M32 37l3 9 8 3-8 3-3 9-3-9-8-3 8-3zm138-23 2 7 7 2-7 3-2 7-3-7-6-3 6-2z"
        />
        <path
          d="M17 76l7 2m9 10-5 5m151-44 7-4"
          stroke="#9583c5"
          strokeWidth="3"
        />
      </g>
    </motion.svg>
  );
}
