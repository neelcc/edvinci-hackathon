import { createAuthClient } from "better-auth/react";
import { origin } from "@/lib/api";
export const auth = createAuthClient({
  baseURL: origin,
  fetchOptions: { credentials: "include" },
});
export const verificationURL = location.origin + "/verified";
