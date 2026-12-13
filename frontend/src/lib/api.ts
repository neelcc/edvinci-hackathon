export const origin =
  import.meta.env.VITE_API_ORIGIN ||
  (import.meta.env.DEV ? "http://localhost:3000" : location.origin);
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public ref?: string,
  ) {
    super(message);
  }
}
export async function request(
  path: string,
  signal?: AbortSignal,
  body?: object | null,
  accept = "application/json",
) {
  const response = await fetch(origin + path, {
    credentials: "include",
    signal,
    headers: {
      Accept: accept,
      ...(body && { "Content-Type": "application/json" }),
    },
    ...(body !== undefined && {
      method: "POST",
      body: body ? JSON.stringify(body) : undefined,
    }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if (response.status === 401)
      window.dispatchEvent(new Event("session-expired"));
    const delay = response.headers.get("Retry-After");
    throw new ApiError(
      response.status,
      (data.errors?.[0]?.msg ??
        data.message ??
        "Request failed (" + response.status + ")") +
        (delay ? " Retry after " + delay + " seconds." : ""),
      data.errors?.[0]?.ref ??
        response.headers.get("X-Request-Id") ??
        undefined,
    );
  }
  return response;
}
export async function api<T>(
  path: string,
  signal?: AbortSignal,
  body?: object | null,
): Promise<T> {
  return (await request(path, signal, body)).json();
}
export const errorText = (error: unknown) =>
  error instanceof Error
    ? error.message
    : "The request could not be completed.";
