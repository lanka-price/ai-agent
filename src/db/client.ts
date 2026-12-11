import { PrismaClient } from "@prisma/client";
import { config } from "../config/index.js";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

function createPrismaClient(): PrismaClient {
  if (!config.databaseUrl) return new PrismaClient({ log: ["error"] });
  return new PrismaClient({
    datasources: { db: { url: config.databaseUrl } },
    log: config.nodeEnv === "development" ? ["warn", "error"] : ["error"],
  });
}

/** Secondary adapter only. Production price reads default to the Supabase Data API. */
export const prisma = globalForPrisma.prisma ?? createPrismaClient();
if (config.nodeEnv !== "production") globalForPrisma.prisma = prisma;
