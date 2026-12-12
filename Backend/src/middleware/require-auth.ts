import type { RequestHandler } from "express";
import { fromNodeHeaders } from "better-auth/node";
import { auth } from "../config/auth.js";

export const requireAuth: RequestHandler = async (req, res, next) => {
    const data = await auth.api.getSession({
        headers: fromNodeHeaders(req.headers),
    });

    if (!data) {
        res.status(401).json({
            success: false,
            message: "Unauthorized",
        });

        return;
    }

    req.user = data.user;
    req.session = data.session;

    next();
};
