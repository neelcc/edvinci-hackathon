import { Credentials } from "google-auth-library";
import { prisma } from "../../config/database.js";
import createHttpError from "http-errors";

export class GoogleDriveService {
    constructor() { }

    async saveTokens(tokens: Credentials, googleAccountId: string, googleEmail: string)  {
        
        if(!tokens.access_token || !tokens.refresh_token || !tokens.expiry_date || !tokens.scope) {
            throw createHttpError(400, "Missing required token fields");
        }

        if(!googleAccountId || !googleEmail) {
            throw createHttpError(400, "Missing required Google account fields");
        }


        return await prisma.driveConnection.create({
            data: {
                accessToken: tokens.access_token,
                refreshToken: tokens.refresh_token,
                scopes: [tokens.scope],
                accessTokenExpiresAt: new Date(tokens.expiry_date),
                googleAccountId: googleAccountId,
                googleEmail: googleEmail,
                userId : "1", 
            },
            select: {
                id: true,
            }
        })
    }

}