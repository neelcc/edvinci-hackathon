import winston from "winston";
import { env } from "../config/env.js";

const { combine, timestamp, printf, colorize, errors, json } = winston.format;

const devFormat = combine(
    colorize(),
    timestamp(),
    errors({ stack: true }),
    printf(({ level, message, timestamp, stack, ...fields }) => {
        const context =
            fields.module === "ingestion" ||
            fields.module === "learn" ||
            fields.module === "practice" ||
            fields.module === "recall"
                ? " " +
                  Object.entries(fields)
                      .map(([key, value]) => key + "=" + JSON.stringify(value))
                      .join(" ")
                : "";
        return `${timestamp} [${level}]: ${stack || message}${context}`;
    }),
);

const prodFormat = combine(timestamp(), errors({ stack: true }), json());

export const logger = winston.createLogger({
    level: env.LOG_LEVEL,
    format: env.NODE_ENV === "production" ? prodFormat : devFormat,
    transports: [
        new winston.transports.Console(),
        new winston.transports.File({
            filename: "logs/error.log",
            level: "error",
            format: combine(timestamp(), errors({ stack: true }), json()),
        }),
        new winston.transports.File({
            filename: "logs/combined.log",
            format: combine(timestamp(), errors({ stack: true }), json()),
        }),
    ],
    exceptionHandlers: [new winston.transports.File({ filename: "logs/exceptions.log" })],
    rejectionHandlers: [new winston.transports.File({ filename: "logs/rejections.log" })],
});
