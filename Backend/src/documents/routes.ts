import { randomUUID } from "node:crypto";
import express from "express";
import createHttpError from "http-errors";
import { z } from "zod";
import { prisma } from "../config/database.js";
import { env } from "../config/env.js";
import { DRIVE_FILE_SCOPE } from "../config/google-drive.js";
import { googleDriveService } from "../integrations/google-drive/google.services.js";
import { requireAuth } from "../middleware/require-auth.js";
import { formats, getDriveMetadata } from "./drive.js";

const router = express.Router();
router.use(requireAuth, (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
});

const eligible = ["NOT_INDEXED", "FAILED"] as const;

export async function enqueueDocuments(userId: string, documentIds: string[]) {
    return prisma.$transaction(async (tx) => {
        const documents = await tx.document.updateManyAndReturn({
            where: { userId, id: { in: documentIds }, status: { in: [...eligible] } },
            data: { status: "QUEUED", processingError: null, revision: randomUUID() },
            select: { id: true },
        });
        await tx.ingestionJob.createMany({ data: documents.map(({ id }) => ({ documentId: id })) });
        return documents.map(({ id }) => id);
    });
}

router.get("/", async (req, res) => {
    const documents = await prisma.document.findMany({
        where: { userId: req.user!.id },
        orderBy: { createdAt: "desc" },
        select: {
            id: true,
            name: true,
            mimeType: true,
            sizeBytes: true,
            status: true,
            processingError: true,
            revision: true,
        },
    });
    res.json(documents.map((doc) => ({ ...doc, sizeBytes: doc.sizeBytes?.toString() ?? null })));
});

router.get("/picker", async (req, res) => {
    if (!env.GOOGLE_PICKER_API_KEY || !env.GOOGLE_PICKER_APP_ID) {
        throw createHttpError(503, "Configure the Google Picker API key and Cloud project number.");
    }
    const { token, connection } = await googleDriveService.authorize(req.user!.id, true);
    if (!connection.scopes.includes(DRIVE_FILE_SCOPE)) {
        throw createHttpError(409, "Reconnect Google Drive to grant access through Picker.");
    }
    res.set("Cache-Control", "no-store").json({
        token,
        apiKey: env.GOOGLE_PICKER_API_KEY,
        appId: env.GOOGLE_PICKER_APP_ID,
        mimeTypes: [...formats.keys()].join(","),
    });
});

const ids = (field: "fileIds" | "documentIds", body: unknown) => {
    const parsed = z
        .array(field === "fileIds" ? z.string().regex(/^[A-Za-z0-9_-]{1,200}$/) : z.uuid())
        .min(1)
        .max(50)
        .safeParse((body as Record<string, unknown> | undefined | null)?.[field]);
    if (!parsed.success) throw createHttpError(400, "Supply between 1 and 50 valid identifiers.");
    return [...new Set(parsed.data)];
};

router.post("/import", async (req, res) => {
    const userId = req.user!.id;
    const fileIds = ids("fileIds", req.body);
    const { drive } = await googleDriveService.authorize(userId);
    const metadata = [];
    for (let start = 0; start < fileIds.length; start += 5) {
        metadata.push(
            ...(await Promise.all(
                fileIds.slice(start, start + 5).map((id) => getDriveMetadata(drive, id)),
            )),
        );
    }
    const imported = await prisma.document.createMany({
        data: metadata.map(({ format, ...file }) => ({ ...file, userId })),
        skipDuplicates: true,
    });
    res.json({ imported: imported.count });
});

router.post("/enqueue", async (req, res) => {
    const queued = await enqueueDocuments(req.user!.id, ids("documentIds", req.body));
    res.status(202).json({ queued });
});

export default router;
