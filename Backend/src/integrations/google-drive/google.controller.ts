import { randomUUID } from "node:crypto";
import { Request, Response } from "express";
import createHttpError from "http-errors";
import { createOAuthClient, DRIVE_SCOPES } from "../../config/google-drive.js";
import { prisma } from "../../config/database.js";
import { env } from "../../config/env.js";
import { GoogleDriveService } from "./google.services.js";

export class GoogleDriveController {
    constructor(private googleDriveService: GoogleDriveService) {}

    async connectToGoogleDrive(req: Request, res: Response) {
        const identifier = "drive-oauth:" + req.session!.id;
        const state = randomUUID();
        await prisma.$transaction([
            prisma.verification.deleteMany({
                where: {
                    identifier: { startsWith: "drive-oauth:" },
                    expiresAt: { lte: new Date() },
                },
            }),
            prisma.verification.create({
                data: {
                    id: state,
                    identifier,
                    value: state,
                    expiresAt: new Date(Date.now() + 600_000),
                },
            }),
        ]);
        res.set("Cache-Control", "no-store").redirect(
            createOAuthClient().generateAuthUrl({
                access_type: "offline",
                scope: DRIVE_SCOPES,
                prompt: "consent",
                state,
            }),
        );
    }

    async getGoogleDriveCallback(req: Request, res: Response) {
        const { code, state } = req.query;
        if (typeof state !== "string")
            throw createHttpError(400, "Invalid Drive authorization state");
        const consumed = await prisma.verification.deleteMany({
            where: {
                id: state,
                identifier: "drive-oauth:" + req.session!.id,
                expiresAt: { gt: new Date() },
            },
        });
        if (!consumed.count)
            throw createHttpError(400, "Invalid or expired Drive authorization state");
        if (typeof code !== "string" || !code) {
            throw createHttpError(400, "Google Drive authorization was declined or cancelled");
        }

        const oauth = createOAuthClient();
        const { tokens, identity } = await (async () => {
            try {
                const { tokens } = await oauth.getToken(code);
                if (!tokens.id_token) throw new Error();
                const ticket = await oauth.verifyIdToken({
                    idToken: tokens.id_token,
                    audience: env.GOOGLE_DRIVE_CLIENT_ID,
                });
                return { tokens, identity: ticket.getPayload() };
            } catch {
                throw createHttpError(
                    400,
                    "Google Drive authorization could not be verified. Reconnect Google Drive.",
                );
            }
        })();
        if (!identity?.sub || !identity.email)
            throw createHttpError(400, "Invalid Google identity");
        await this.googleDriveService.saveTokens(
            req.user!.id,
            tokens,
            identity.sub,
            identity.email,
        );
        const destination = new URL("/documents", env.BETTER_AUTH_URL);
        res.set("Cache-Control", "no-store").redirect(destination.toString());
    }
}
