import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'
import { sqliteUrl } from './sqliteUrl'
import { PrismaClient } from '@prisma/client'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

function createClient() {
  const url = sqliteUrl(false)
  if (!url) throw new Error('Set DATABASE_URL to the Copal SQLite database')
  return new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url }, { timestampFormat: 'unixepoch-ms' }),
    log: ['query'],
  })
}

export const db =
  globalForPrisma.prisma ?? createClient()

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db