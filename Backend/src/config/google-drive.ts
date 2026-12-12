import { google } from "googleapis";
import { env } from "./env.js";

export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const DRIVE_SCOPES = ["openid", "email", DRIVE_FILE_SCOPE];

export function createOAuthClient() {
    return new google.auth.OAuth2(
        env.GOOGLE_DRIVE_CLIENT_ID,
        env.GOOGLE_DRIVE_CLIENT_SECRET,
        env.GOOGLE_DRIVE_REDIRECT_URI,
    );
}
