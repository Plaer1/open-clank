import "dotenv/config";
import { defineConfig } from "prisma/config";
import { sqliteUrl } from "./src/lib/sqliteUrl";

export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: { url: sqliteUrl() },
});
