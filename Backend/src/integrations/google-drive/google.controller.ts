import { Request, Response } from "express";
import { createOAuthClient, DRIVE_SCOPES } from "../../config/google-drive.js";
import createHttpError from "http-errors";
import { GoogleDriveService } from "./google.services.js";
import { env } from "../../config/env.js";
export class GoogleDriveController {

    constructor(private googleDriveService: GoogleDriveService) {

    }

    connectToGoogleDrive(req: Request, res: Response) {

        const oauthClient = createOAuthClient();

        const authorizationUrl = oauthClient.generateAuthUrl({
            access_type: "offline",
            scope: DRIVE_SCOPES,
            prompt: "consent",
            state: "stateToken",
        });

        console.log("Authorization URL:", authorizationUrl);

        res.redirect(authorizationUrl);

    }

    async getGoogleDriveCallback(req: Request, res: Response) {
        // I HAVE TO IMPLEMENT STATE VALIDATION.

        const session = req.session;

        const oauthClient = createOAuthClient();
        const code = req.query.code as string;
        const state = req.query.state as string;
        const { tokens } = await oauthClient.getToken(code);

        if (!tokens) {
            const error = createHttpError(400, "Failed to retrieve tokens from Google Drive");
            throw error;
        }

        if (!tokens.id_token) {
            throw createHttpError(400, "Google ID token is missing");
        }

        const ticket = await oauthClient.verifyIdToken({
            idToken: tokens.id_token,
            audience: env.GOOGLE_DRIVE_CLIENT_ID
        });


        const payload = ticket.getPayload();

        if (!payload?.sub || !payload.email) {
            throw createHttpError(400, "Invalid Google identity");
        }

        const googleAccountId = payload.sub;
        const googleEmail = payload.email;

        const response = await this.googleDriveService.saveTokens(tokens, googleAccountId, googleEmail);

        if (!response) {
            throw createHttpError(500, "Failed to save tokens to the database");
        }

        res.json({
            message: "Google Drive connected successfully",
        });


    }

}