import { NextFunction, Request, Response } from "express";
import { v4 as uuidv4 } from "uuid";
import createHttpError, { HttpError } from "http-errors";
import { ZodError } from "zod";

export const globalErrorHandler = (
    err: HttpError,
    req: Request,
    res: Response,
    next: NextFunction,
) => {
    const errorId = res.locals.requestId ?? uuidv4();
    const documentRequest =
        req.path.startsWith("/api/documents") || req.path.startsWith("/api/integrations/drive");
    if (documentRequest) {
        const expected = createHttpError.isHttpError(err);
        if (expected && err.headers?.["Retry-After"])
            res.set("Retry-After", err.headers["Retry-After"]);
        console.log("----------------------------")
        console.log("error", err )
        console.log("----------------------------")
        res.status(expected ? err.status : 500).json({
            errors: [
                { ref: errorId, msg: expected ? err.message : "The document request failed." },
            ],
        });
        return;
    }

    const statusCode = err.status || (err instanceof ZodError ? 400 : 500);
    const isProduction = process.env.NODE_ENV === "production";
    const message = isProduction ? "An unexpected error occurred." : err.message;

    if (err instanceof ZodError) {
        res.status(statusCode).json({
            errors: [
                {
                    ref: errorId,
                    type: err.name,
                    msg: message,
                    path: req.path,
                    location: "server",
                    stack: isProduction ? null : err.stack,
                },
            ],
        });
        return;
    }

    // console.log(err.message, {
    //     id: errorId,
    //     error: err.stack,
    //     path: req.path,
    //     method: req.method,
    // });

    res.status(statusCode).json({
        errors: [
            {
                ref: errorId,
                type: err.name,
                msg: message,
                path: req.path,
                location: "server",
                stack: isProduction ? null : err.stack,
            },
        ],
    });
};
