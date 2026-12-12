import type { Credentials } from "google-auth-library";
import createHttpError from "http-errors";
import { google } from "googleapis";
import { prisma } from "../../config/database.js";
import { createOAuthClient, DRIVE_FILE_SCOPE } from "../../config/google-drive.js";

export class GoogleDriveService {
    async saveTokens(
        userId: string,
        tokens: Credentials,
        googleAccountId: string,
        googleEmail: string,
    ) {
        const scopes = tokens.scope?.split(/\s+/) ?? [];
        if (!tokens.access_token || !tokens.expiry_date || !scopes.includes(DRIVE_FILE_SCOPE)) {
            throw createHttpError(400, "Grant Google Drive file access and try again.");
        }
        const old = await prisma.driveConnection.findUnique({ where: { userId } });
        const refreshToken =
            tokens.refresh_token ??
            (old?.googleAccountId === googleAccountId && old.scopes.includes(DRIVE_FILE_SCOPE)
                ? old.refreshToken
                : null);
        if (!refreshToken)
            throw createHttpError(
                400,
                "Google did not grant offline access. Reconnect Google Drive.",
            );

        const data = {
            googleAccountId,
            googleEmail,
            refreshToken,
            scopes,
            accessToken: tokens.access_token,
            accessTokenExpiresAt: new Date(tokens.expiry_date),
            status: "CONNECTED" as const,
        };
        await prisma.driveConnection.upsert({
            where: { userId },
            create: { userId, ...data },
            update: data,
            select: { id: true },
        });
    }

    async authorize(userId: string, forceRefresh = false) {
        const connection = await prisma.driveConnection.findUnique({ where: { userId } });
        if (!connection || connection.status !== "CONNECTED") {
            throw createHttpError(409, "Connect Google Drive to continue.");
        }
        const oauth = createOAuthClient();
        oauth.setCredentials({
            refresh_token: connection.refreshToken,
            access_token: forceRefresh ? undefined : connection.accessToken,
            expiry_date: connection.accessTokenExpiresAt.getTime(),
        });
        try {
            const { token } = await oauth.getAccessToken();
            if (!token) throw createHttpError(502, "Google Drive did not return an access token.");
            if (token !== connection.accessToken && oauth.credentials.expiry_date) {
                await prisma.driveConnection.updateMany({
                    where: { id: connection.id, updatedAt: connection.updatedAt },
                    data: {
                        accessToken: token,
                        accessTokenExpiresAt: new Date(oauth.credentials.expiry_date),
                    },
                });
            }
            return { token, connection, drive: google.drive({ version: "v3", auth: oauth }) };
        } catch (error) {
            const provider = error as { response?: { data?: { error?: string } } };
            if (provider.response?.data?.error === "invalid_grant") {
                await prisma.driveConnection.updateMany({
                    where: { id: connection.id, refreshToken: connection.refreshToken },
                    data: { status: "REAUTH_REQUIRED" },
                });
                throw createHttpError(
                    409,
                    "Google Drive access expired or was revoked. Reconnect Google Drive.",
                );
            }
            throw createHttpError(502, "Google Drive authorization is temporarily unavailable.");
        }
    }
}

export const googleDriveService = new GoogleDriveService();
