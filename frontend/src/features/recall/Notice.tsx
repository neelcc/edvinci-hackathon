import { ApiError, errorText } from "@/lib/api";
export function Notice({
  error,
  retry,
}: {
  error: unknown;
  retry?: () => void;
}) {
  return (
    <div role="alert" className="rc-error">
      {errorText(error)}{" "}
      {error instanceof ApiError && error.ref && (
        <small>Reference {error.ref}</small>
      )}{" "}
      {retry && <button onClick={retry}>Retry</button>}
    </div>
  );
}
