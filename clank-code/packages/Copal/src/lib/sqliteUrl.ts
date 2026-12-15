import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Prisma 6 resolved relative SQLite paths against its schema directory.
export function sqliteUrl(includeParameters = true): string | undefined {
  const raw = process.env.DATABASE_URL;
  if (!raw?.startsWith("file:")) return raw;
  const separator = raw.indexOf("?");
  const location = separator < 0 ? raw : raw.slice(0, separator);
  const parameters = includeParameters && separator >= 0 ? raw.slice(separator) : "";
  if (location === "file::memory:") return location + parameters;
  const file = location.startsWith("file://")
    ? fileURLToPath(location)
    : resolve(process.cwd(), "prisma", location.slice(5));
  return "file:" + file + parameters;
}
