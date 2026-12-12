import createHttpError from "http-errors";
import type { drive_v3 } from "googleapis";

const word = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const slides = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

export const formats = new Map([
    ["application/pdf", { extension: "pdf", format: "pdf" }],
    ["text/plain", { extension: "txt", format: "md" }],
    ["text/markdown", { extension: "md", format: "md" }],
    [word, { extension: "docx", format: "docx" }],
    [slides, { extension: "pptx", format: "pptx" }],
    [
        "application/vnd.google-apps.document",
        { extension: "docx", format: "docx", exportMime: word },
    ],
    [
        "application/vnd.google-apps.presentation",
        { extension: "pptx", format: "pptx", exportMime: slides },
    ],
]);
export const maxFileBytes = 25 * 1024 * 1024;

export async function driveRequest<T>(request: () => Promise<T>) {
    try {
        return await request();
    } catch (error) {
        const status = (error as { response?: { status?: number } }).response?.status;
        if (status === 401) throw createHttpError(409, "Reconnect Google Drive and try again.");
        if (status === 403 || status === 404)
            throw createHttpError(404, "The Drive file is inaccessible or was deleted.");
        throw createHttpError(502, "Google Drive is temporarily unavailable.");
    }
}

export async function getDriveMetadata(
    drive: drive_v3.Drive,
    driveFileId: string,
    signal = AbortSignal.timeout(15_000),
) {
    const { data } = await driveRequest(() =>
        drive.files.get(
            {
                fileId: driveFileId,
                supportsAllDrives: true,
                fields: "id,name,mimeType,size,modifiedTime,trashed,capabilities(canDownload)",
            },
            { signal, timeout: 15_000 },
        ),
    );
    const { name, mimeType, modifiedTime, size } = data;
    if (data.trashed || data.capabilities?.canDownload === false) {
        throw createHttpError(404, "The Drive file is deleted or cannot be downloaded.");
    }
    if (
        !data.id ||
        !name ||
        !mimeType ||
        !modifiedTime ||
        !Number.isFinite(Date.parse(modifiedTime))
    ) {
        throw createHttpError(502, "Google Drive returned incomplete file metadata.");
    }
    const format = formats.get(mimeType);
    if (!format) throw createHttpError(415, "Unsupported Drive file type.");
    const sizeBytes = size && /^\d+$/.test(size) ? BigInt(size) : null;
    if (sizeBytes !== null && sizeBytes > maxFileBytes)
        throw createHttpError(413, "Drive files must be 25 MiB or smaller.");
    return {
        driveFileId: data.id,
        name,
        mimeType,
        sizeBytes,
        driveModifiedAt: new Date(modifiedTime),
        format,
    };
}
