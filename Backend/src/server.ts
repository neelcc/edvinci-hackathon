import { app } from "./app.js";
import { prisma } from "./config/database.js";
import { env } from "./config/env.js";
import { logger } from "./utils/logger.js";

async function bootstrap() {
    try {
        await prisma.$connect();

        logger.info("PostgreSQL connected");

        const server = app.listen(env.PORT, () => {
            logger.info(`Server running on port ${env.PORT}`);
        });

        const shutdown = (signal: string) => {
            logger.info(`Received ${signal}`);

            server.close(async () => {
                try {
                    await prisma.$disconnect();
                    process.exit(0);
                } catch {
                    process.exit(1);
                }
            });
        };

        process.once("SIGTERM", () => shutdown("SIGTERM"));
        process.once("SIGINT", () => shutdown("SIGINT"));
    } catch (error) {
        logger.error("Application startup failed", { error });

        await prisma.$disconnect();
        process.exit(1);
    }
}

void bootstrap();
