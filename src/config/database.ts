import { PrismaClient } from '../generated/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import * as dotenv from 'dotenv';

dotenv.config();

// ── Shared pg Pool ────────────────────────────────────────────
// Used by both Prisma adapter AND raw SQL (Method C)
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  min: 2,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

// ── Prisma Client with PrismaPg Adapter ──────────────────────
// Method A (ORM) and Method B (Hybrid)
const adapter = new PrismaPg(pool);

export const prisma = new PrismaClient({
  adapter,
  log: ['error'],
});

// ── Connect Function ──────────────────────────────────────────
export const connectDB = async (): Promise<void> => {
  try {
    await prisma.$connect();
    await pool.query('SELECT PostGIS_Version()');
    console.log('✅ PostgreSQL + PostGIS connected');
    console.log('✅ Prisma client ready');
  } catch (error) {
    console.error('❌ Database connection failed:', error);
    process.exit(1);
  }
};