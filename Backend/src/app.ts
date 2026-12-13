import express from "express";
import { fileURLToPath } from "node:url";
import documentsRouter from "./documents/routes.js";
import learnRouter from "./learn/learn.routes.js";
import recallRouter from "./recall/routes.js";
import practiceRouter from "./practice/routes.js";
import cors from "cors";
import helmet from "helmet";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { auth } from "./config/auth.js";
import { env } from "./config/env.js";
import userRouter from "./routes/user.routes.js";
import googleDriveRoutes from "./integrations/google-drive/google.routes.js";
import { globalErrorHandler } from "./middleware/global-error-handler.js";
import webhookRoutes from "./routes/webhook.routes.js";

export const app = express();

app.disable("x-powered-by");

app.use(helmet());

app.use(
    cors({
        origin: env.CLIENT_URL,
        credentials: true,
        methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
        exposedHeaders: ["Retry-After", "X-Request-Id"],
        allowedHeaders: ["Content-Type", "Authorization"],
    }),
);

app.all("/api/auth/*splat", toNodeHandler(auth));
app.use("/api/webhooks", webhookRoutes);

app.use(express.json({ limit: "1mb" }));

app.use("/api/integrations/drive", googleDriveRoutes);
app.use("/api/documents", learnRouter, practiceRouter, recallRouter, documentsRouter);
app.use(
    "/documents",
    helmet({
        referrerPolicy: { policy: "strict-origin-when-cross-origin" },
        crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
        contentSecurityPolicy: {
            directives: {
                scriptSrc: ["'self'", "https://apis.google.com", "https://www.gstatic.com"],
                upgradeInsecureRequests: env.NODE_ENV === "production" ? [] : null,
                frameSrc: [
                    "https://docs.google.com",
                    "https://drive.google.com",
                    "https://accounts.google.com",
                ],
                connectSrc: ["'self'", "https://*.google.com", "https://*.googleapis.com"],
            },
        },
    }),
    express.static(fileURLToPath(new URL("../dist/documents-web/", import.meta.url))),
);
app.get("/api/me", async (req, res) => {
    const session = await auth.api.getSession({
        headers: fromNodeHeaders(req.headers),
    });
    return res.json(session);
});

app.get("/health", (_req, res) => {
    res.status(200).json({
        status: "ok",
        service: "rag-drive",
    });
});

app.use("/api/users", userRouter);

app.use((_req, res) => {
    res.status(404).json({
        success: false,
        message: "Route not found",
    });
});

app.use(globalErrorHandler);
