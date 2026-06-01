import { pool } from '../config/database';
import * as dotenv from 'dotenv';

dotenv.config();

// ── Configuration ─────────────────────────────────────────────
const TOTAL_VEHICLES  = 1000000;   // 1 million vehicles
const BATCH_SIZE      = 5000;      // insert 5000 rows per query
const TOTAL_BATCHES   = TOTAL_VEHICLES / BATCH_SIZE;

// Dhaka bounding box
const DHAKA_BOUNDS = {
  minLat:  23.7011,
  maxLat:  23.8833,
  minLng:  90.3330,
  maxLng:  90.4738,
};

const VEHICLE_TYPES  = ['car', 'bike', 'cng'] as const;
const VEHICLE_STATUS = ['available', 'busy', 'offline'] as const;

// ── Helpers ───────────────────────────────────────────────────
function randomInRange(min: number, max: number): number {
  return Math.random() * (max - min) + min;
}

function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function randomItem<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  if (minutes > 0) return `${minutes}m ${remainingSeconds}s`;
  return `${seconds}s`;
}

function formatNumber(n: number): string {
  return n.toLocaleString();
}

// ── Progress Bar (manual, no external lib needed) ─────────────
function printProgress(
  current: number,
  total: number,
  startTime: number
): void {
  const percent    = Math.floor((current / total) * 100);
  const filled     = Math.floor(percent / 2);
  const empty      = 50 - filled;
  const bar        = '█'.repeat(filled) + '░'.repeat(empty);
  const elapsed    = Date.now() - startTime;
  const rate       = current / (elapsed / 1000);
  const remaining  = Math.floor((total - current) / rate);
  const etaStr     = formatDuration(remaining * 1000);

  process.stdout.write(
    `\r[${bar}] ${percent}% | ` +
    `${formatNumber(current)}/${formatNumber(total)} rows | ` +
    `${Math.floor(rate).toLocaleString()} rows/s | ` +
    `ETA: ${etaStr}   `
  );
}

// ── Core Seeder Function ──────────────────────────────────────
async function generateBatch(batchIndex: number): Promise<string> {
  const values: string[] = [];

  for (let i = 0; i < BATCH_SIZE; i++) {
    const globalIndex   = batchIndex * BATCH_SIZE + i + 1;
    const vehicleCode   = `V-${String(globalIndex).padStart(7, '0')}`;
    const vehicleType   = randomItem(VEHICLE_TYPES);
    const status        = randomItem(VEHICLE_STATUS);
    const lat           = randomInRange(DHAKA_BOUNDS.minLat, DHAKA_BOUNDS.maxLat);
    const lng           = randomInRange(DHAKA_BOUNDS.minLng, DHAKA_BOUNDS.maxLng);

    values.push(
      `('${vehicleCode}', '${vehicleType}', '${status}', `+ ` ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326))`
    );
  }

  return values.join(',\n');
}

async function insertBatch(valuesSQL: string): Promise<void> {
  await pool.query(`
    INSERT INTO vehicles
      (vehicle_code, vehicle_type, status, location)
    VALUES ${valuesSQL}
    ON CONFLICT (vehicle_code) DO NOTHING
  `);
}

// ── User Seeder (for TC4 and TC7) ────────────────────────────
async function seedUsers(count: number = 10000): Promise<void> {
  console.log(`\n📍 Seeding ${formatNumber(count)} users...`);

  const values: string[] = [];

  for (let i = 1; i <= count; i++) {
    const userCode = `U-${String(i).padStart(5, '0')}`;
    const lat      = randomInRange(DHAKA_BOUNDS.minLat, DHAKA_BOUNDS.maxLat);
    const lng      = randomInRange(DHAKA_BOUNDS.minLng, DHAKA_BOUNDS.maxLng);

    values.push(
      `('${userCode}', ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326))`
    );
  }

  await pool.query(`
    INSERT INTO users (user_code, location)
    VALUES ${values.join(',\n')}
    ON CONFLICT (user_code) DO NOTHING
  `);

  console.log(`✅ ${formatNumber(count)} users seeded successfully`);
}

// ── Pre-Seed Checks ───────────────────────────────────────────
async function preSeedChecks(): Promise<boolean> {
  console.log('🔍 Running pre-seed checks...\n');

  // Check PostGIS
  const postgisCheck = await pool.query(`
    SELECT PostGIS_Version() AS version
  `);
  console.log(`✅ PostGIS:      ${postgisCheck.rows[0].version.split(' ')[0]}`);

  // Check existing vehicle count
  const countResult = await pool.query(`
    SELECT COUNT(*) AS count FROM vehicles
  `);
  const existingCount = parseInt(countResult.rows[0].count);

  if (existingCount > 0) {
    console.log(`\n⚠️  Table already has ${formatNumber(existingCount)} vehicles.`);
    console.log('   Truncating table before seeding...');
    await pool.query('TRUNCATE TABLE vehicles RESTART IDENTITY CASCADE');
    console.log('✅ Table cleared\n');
  }

  // Check GIST index exists
  const indexCheck = await pool.query(`
    SELECT indexname FROM pg_indexes
    WHERE tablename = 'vehicles'
      AND indexname = 'idx_vehicles_location'
  `);

  if (indexCheck.rows.length > 0) {
    console.log('✅ GIST index:   idx_vehicles_location exists');
  } else {
    console.log('⚠️  GIST index missing — creating now...');
    await pool.query(`
      CREATE INDEX idx_vehicles_location ON vehicles USING GIST(location)
    `);
    console.log('✅ GIST index:   created');
  }

  return true;
}

// ── Post-Seed Verification ────────────────────────────────────
async function postSeedVerification(): Promise<void> {
  console.log('\n\n🔍 Running post-seed verification...\n');

  // Total count
  const total = await pool.query('SELECT COUNT(*) AS count FROM vehicles');
  console.log(`✅ Total vehicles:     ${formatNumber(parseInt(total.rows[0].count))}`);

  // Count by type
  const byType = await pool.query(`
    SELECT vehicle_type, COUNT(*) AS count
    FROM vehicles
    GROUP BY vehicle_type
    ORDER BY vehicle_type
  `);
  console.log('\n📊 Distribution by type:');
  byType.rows.forEach(row => {
    const pct = ((parseInt(row.count) / TOTAL_VEHICLES) * 100).toFixed(1);
    console.log(`   ${row.vehicle_type.padEnd(6)}: ${formatNumber(parseInt(row.count))} (${pct}%)`);
  });

  // Count by status
  const byStatus = await pool.query(`
    SELECT status, COUNT(*) AS count
    FROM vehicles
    GROUP BY status
    ORDER BY status
  `);
  console.log('\n📊 Distribution by status:');
  byStatus.rows.forEach(row => {
    const pct = ((parseInt(row.count) / TOTAL_VEHICLES) * 100).toFixed(1);
    console.log(`   ${row.status.padEnd(10)}: ${formatNumber(parseInt(row.count))} (${pct}%)`);
  });

  // Bounding box check — confirms all points are within Dhaka
  const bbox = await pool.query(`
    SELECT
      ROUND(MIN(ST_Y(location))::numeric, 6) AS min_lat,
      ROUND(MAX(ST_Y(location))::numeric, 6) AS max_lat,
      ROUND(MIN(ST_X(location))::numeric, 6) AS min_lng,
      ROUND(MAX(ST_X(location))::numeric, 6) AS max_lng
    FROM vehicles
  `);
  const b = bbox.rows[0];
  console.log('\n📍 Bounding box verification:');
  console.log(`   Latitude:  ${b.min_lat} → ${b.max_lat} (Dhaka: 23.685 → 23.883)`);
  console.log(`   Longitude: ${b.min_lng} → ${b.max_lng} (Dhaka: 90.333 → 90.499)`);

  // Sample query — TC1 preview
  console.log('\n🧪 Sample TC1 query (5 nearest available vehicles):');
  const sample = await pool.query(`
    SELECT
      vehicle_code,
      vehicle_type,
      ROUND(ST_Distance(
        location::geography,
        ST_MakePoint(90.4125, 23.8103)::geography
      )::numeric, 1) AS distance_meters
    FROM vehicles
    WHERE status = 'available'
      AND ST_DWithin(
        location::geography,
        ST_MakePoint(90.4125, 23.8103)::geography,
        500
      )
    ORDER BY distance_meters ASC
    LIMIT 5
  `);

  if (sample.rows.length > 0) {
    sample.rows.forEach((row, i) => {
      console.log(
        `   ${i + 1}. ${row.vehicle_code} (${row.vehicle_type}) — ${row.distance_meters}m away`
      );
    });
  } else {
    console.log('   ⚠️  No vehicles found within 500m of sample point');
    console.log('      This is normal — try increasing radius to 2000m');
  }

  // Table size on disk
  const size = await pool.query(`
    SELECT pg_size_pretty(pg_total_relation_size('vehicles')) AS size
  `);
  console.log(`\n💾 Table size on disk: ${size.rows[0].size}`);
}

// ── Main Seeder ───────────────────────────────────────────────
async function seed(): Promise<void> {
  console.log('');
  console.log('🌱 Green DB Research — Vehicle Seeder');
  console.log('══════════════════════════════════════════════');
  console.log(`📦 Target:     ${formatNumber(TOTAL_VEHICLES)} vehicles`);
  console.log(`📦 Batch size: ${formatNumber(BATCH_SIZE)} rows/batch`);
  console.log(`📦 Batches:    ${TOTAL_BATCHES}`);
  console.log(`📍 Area:       Dhaka, Bangladesh`);
  console.log('══════════════════════════════════════════════\n');

  try {
    // Pre-seed checks
    await preSeedChecks();

    console.log('\n🚀 Starting vehicle seeding...\n');

    const startTime     = Date.now();
    let insertedCount   = 0;
    let failedBatches   = 0;

    for (let batchIndex = 0; batchIndex < TOTAL_BATCHES; batchIndex++) {
      try {
        const valuesSQL = await generateBatch(batchIndex);
        await insertBatch(valuesSQL);
        insertedCount += BATCH_SIZE;
        printProgress(insertedCount, TOTAL_VEHICLES, startTime);
      } catch (batchError) {
        failedBatches++;
        console.error(`\n⚠️  Batch ${batchIndex + 1} failed:`, batchError);
        if (failedBatches > 5) {
          throw new Error('Too many batch failures — aborting seed');
        }
      }
    }

    // Seed users for TC4 and TC7
    await seedUsers(1000);

    // Final stats
    const totalTime = Date.now() - startTime;
    console.log('\n\n══════════════════════════════════════════════');
    console.log('✅ Seeding complete!');
    console.log(`⏱️  Total time:      ${formatDuration(totalTime)}`);
    console.log(`📦 Rows inserted:   ${formatNumber(insertedCount)}`);
    console.log(`❌ Failed batches:  ${failedBatches}`);
    console.log(
      `⚡ Avg speed:       ${formatNumber(
        Math.floor(insertedCount / (totalTime / 1000))
      )} rows/sec`
    );
    console.log('══════════════════════════════════════════════');

    // Post-seed verification
    await postSeedVerification();

  } catch (error) {
    console.error('\n❌ Seeding failed:', error);
    throw error;
  } finally {
    await pool.end();
    console.log('\n👋 Database connection closed\n');
  }
}

// ── Run ───────────────────────────────────────────────────────
seed().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});