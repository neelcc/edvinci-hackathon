import createHttpError from "http-errors";
export function rateLimitError(stage: "embedding" | "generation", until: Date) {
    return createHttpError(
        429,
        "Gemini " + stage + " is temporarily rate limited. Try again later.",
        {
            headers: {
                "Retry-After": String(
                    Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000)),
                ),
            },
        },
    );
}

