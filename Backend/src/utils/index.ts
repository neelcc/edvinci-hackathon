import { env } from "../config/env.js";

export function calculateDelay(attempts: number): number {

    const delay = Math.min(env.BASE_DELAY_MS * Math.pow(2, attempts - 1), env.MAX_DELAY_MS);

    return Math.floor(Math.random() * delay);

}

export function isRetryableError(error: {
  name: string;
  statusCode?: number | null;
}): boolean {
  if (
    error.name === "rate_limit_exceeded" ||
    error.name === "concurrent_idempotent_requests"
  ) {
    return true;
  }

  if (
    error.statusCode &&
    error.statusCode >= 500
  ) {
    return true;
  }

  return false;
}
