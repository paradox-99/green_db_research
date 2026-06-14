import { pool } from '../config/database';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as dotenv from 'dotenv';

dotenv.config();

// ── Constants ─────────────────────────────────────────────────
export const ENVIRONMENT = process.env.ENVIRONMENT || 'local_intel';

// ── AWS instance power profiles (estimated TDP, no spec-sheet idle/max published) ──
function getAWSInstanceWatts(): { idle: number; max: number } {
  const instanceType = process.env.AWS_INSTANCE_TYPE || 'm7i-flex.large';
  const profiles: Record<string, { idle: number; max: number }> = {
    't3.micro': { idle: 1.5, max: 5 },
    't3.small': { idle: 2, max: 7 },
    't3.medium': { idle: 3, max: 10 },
    't3.large': { idle: 5, max: 15 },
    'm5.large': { idle: 5, max: 20 },
    'c5.large': { idle: 4, max: 16 },
    'm7i-flex.large': { idle: 4, max: 18 },   // Sapphire Rapids, 2 vCPU
  };
  return profiles[instanceType] || { idle: 4, max: 18 };
}

export const P_IDLE_WATTS = ENVIRONMENT === 'aws_cloud'
  ? getAWSInstanceWatts().idle
  : parseFloat(process.env.P_IDLE_WATTS || '5');

export const P_MAX_WATTS = ENVIRONMENT === 'aws_cloud'
  ? getAWSInstanceWatts().max
  : parseFloat(process.env.P_MAX_WATTS || '25');


// Bangladesh grid carbon intensity (gCO2/kWh)
const CARBON_INTENSITY_BANGLADESH = 612;

// ── Types ─────────────────────────────────────────────────────
export interface EnergyReading {
  executionMs: number;
  cpuPercent: number;
  pActiveWatts: number;
  estimatedJoules: number;
  raplJoules: number | null;
  raplDeviationPct: number | null;
  co2GramsPerQuery: number;
  rowsReturned: number;
  generatedSql: string;
}

export interface ExperimentParams {
  testCase: string;
  method: string;
  cacheState: 'COLD' | 'WARM';
  indexPresent: boolean;
  runNumber: number;
}

// ── RAPL paths ────────────────────────────────────────────────
const RAPL_PATHS = [
  '/sys/class/powercap/intel-rapl/intel-rapl:0/energy_uj',
  '/sys/class/powercap/intel-rapl:0/energy_uj',
  '/sys/class/powercap/intel-rapl/intel-rapl:1/energy_uj',
];

// Find the first available RAPL path
const RAPL_PATH = RAPL_PATHS.find(p => {
  try {
    fs.accessSync(p, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}) || RAPL_PATHS[0];

export function isRaplAvailable(): boolean {
  return fs.existsSync(RAPL_PATH);
}

export function readRaplMicrojoules(): number | null {
  try {
    if (!isRaplAvailable()) {
      return null;
    }
    const raw = fs.readFileSync(RAPL_PATH, 'utf8').trim();
    const parsed = parseInt(raw);
    return parsed;
  } catch (e: any) {
    console.error('❌ RAPL read error:', e.message);
    return null;
  }
}

// ── CPU Usage Reader ──────────────────────────────────────────
export function getCpuPercent(): number {
  // ── macOS (Mac mini): /proc doesn't exist; parse `top` instead ──
  if (ENVIRONMENT === 'local_mac') {
    try {
      // -l 2 takes two samples; the 1st is a since-boot average (discard),
      // the 2nd is the live reading. -n 0 -s 1 keeps it light and ~1s apart.
      const out = execSync("top -l 2 -n 0 -s 1 | grep 'CPU usage'", { encoding: 'utf8' });
      const lines = out.trim().split('\n');
      const last = lines[lines.length - 1];   // second sample
      // format: "CPU usage: 6.25% user, 12.50% sys, 81.25% idle"
      const m = last.match(/([\d.]+)%\s*idle/);
      if (!m) return 50;
      const idle = parseFloat(m[1]);
      return parseFloat((100 - idle).toFixed(2));
    } catch {
      return 50; // fallback estimate
    }
  }

  // ── Linux (local_intel, aws_cloud): read /proc/stat ──
  try {
    // Read /proc/stat for accurate CPU usage
    const stat1 = fs.readFileSync('/proc/stat', 'utf8')
      .split('\n')[0].split(' ').filter(Boolean).slice(1)
      .map(Number);

    // Wait 100ms then read again
    execSync('sleep 0.1');

    const stat2 = fs.readFileSync('/proc/stat', 'utf8')
      .split('\n')[0].split(' ').filter(Boolean).slice(1)
      .map(Number);

    const idle1 = stat1[3];
    const idle2 = stat2[3];
    const total1 = stat1.reduce((a, b) => a + b, 0);
    const total2 = stat2.reduce((a, b) => a + b, 0);

    const idleDelta = idle2 - idle1;
    const totalDelta = total2 - total1;

    return parseFloat(
      ((1 - idleDelta / totalDelta) * 100).toFixed(2)
    );
  } catch {
    return 50; // fallback estimate
  }
}

// ── Flush PostgreSQL Cache (Cold Cache) ───────────────────────
export async function flushCache(): Promise<void> {
  try {
    // Discard PostgreSQL shared buffers
    await pool.query('DISCARD ALL');
    await pool.query('SELECT pg_stat_reset()');

    // Drop OS page cache (requires sudo)
    // inside flushCache(), replace the OS-cache section:
    try {
      if (ENVIRONMENT === 'local_mac') {
        execSync('sync && purge', { stdio: 'ignore' });   // macOS
      } else {
        execSync('sync && echo 3 | sudo tee /proc/sys/vm/drop_caches', { stdio: 'ignore' });
      }
    } catch {
      console.warn('⚠️ OS cache flush skipped');
    }
  } catch (error) {
    console.warn('⚠️  Cache flush warning:', error);
  }
}

// ── Warm Up Cache (Warm Cache) ────────────────────────────────
export async function warmCache(
  queryFn: () => Promise<any>
): Promise<void> {
  // Run query 3 times to pre-load data into PostgreSQL shared buffers
  for (let i = 0; i < 3; i++) {
    await queryFn();
  }
}

// ── Energy Estimation Formula ─────────────────────────────────
export function estimateJoules(
  cpuPercent: number,
  executionMs: number
): number {
  const u = cpuPercent / 100;
  const deltaT = executionMs / 1000;           // ms → seconds
  const pActive = P_IDLE_WATTS + (u * (P_MAX_WATTS - P_IDLE_WATTS));
  return parseFloat((pActive * deltaT).toFixed(6));
}

// ── RAPL Validation ───────────────────────────────────────────
export function validateWithRapl(
  estimatedJoules: number,
  raplBefore: number | null,
  raplAfter: number | null,
  executionMs: number          // ← add this parameter
): { raplJoules: number | null; deviationPct: number | null } {

  // RAPL is not reliable for sub-10ms queries
  // Minimum granularity ~1-10ms on Intel CPUs
  if (executionMs < 10) {
    return { raplJoules: null, deviationPct: null };
  }

  if (raplBefore === null || raplAfter === null) {
    return { raplJoules: null, deviationPct: null };
  }

  let raplDelta = raplAfter - raplBefore;
  if (raplDelta < 0) {
    const MAX_RAPL = 262143328850;
    raplDelta = MAX_RAPL - raplBefore + raplAfter;
  }

  const raplJoules = parseFloat((raplDelta / 1_000_000).toFixed(6));
  const deviationPct = parseFloat(
    (Math.abs(estimatedJoules - raplJoules) / raplJoules * 100).toFixed(2)
  );

  return { raplJoules, deviationPct };
}

// ── CO2 Conversion ────────────────────────────────────────────
export function joulesToCO2(joules: number): number {
  const kwh = joules / 3_600_000;
  return parseFloat((kwh * CARBON_INTENSITY_BANGLADESH).toFixed(8));
}

// ── Main Measurement Function ─────────────────────────────────
export async function measureQuery(
  queryFn: () => Promise<{ rows: any[]; sql: string }>,
  params: ExperimentParams
): Promise<EnergyReading> {

  // Handle cache state
  if (params.cacheState === 'COLD') {
    await flushCache();
  } else {
    await warmCache(async () => { await queryFn(); });
  }

  // Read RAPL before
  const raplBefore = readRaplMicrojoules();

  // Read CPU before
  const cpuBefore = getCpuPercent();

  // ── Execute the query ──────────────────────────────────────
  const startTime = performance.now();
  const result = await queryFn();
  const endTime = performance.now();
  // ──────────────────────────────────────────────────────────

  // Read RAPL after
  const raplAfter = readRaplMicrojoules();

  // Read CPU after
  const cpuAfter = getCpuPercent();

  // Calculate metrics
  const executionMs = parseFloat((endTime - startTime).toFixed(3));
  const cpuPercent = parseFloat(
    ((cpuBefore + cpuAfter) / 2).toFixed(2)
  );
  const u = cpuPercent / 100;
  const pActiveWatts = parseFloat(
    (P_IDLE_WATTS + (u * (P_MAX_WATTS - P_IDLE_WATTS))).toFixed(4)
  );
  const estimatedJoules = estimateJoules(cpuPercent, executionMs);
  const { raplJoules, deviationPct } = validateWithRapl(
    estimatedJoules, raplBefore, raplAfter, executionMs
  );
  const co2GramsPerQuery = joulesToCO2(estimatedJoules);

  return {
    executionMs,
    cpuPercent,
    pActiveWatts,
    estimatedJoules,
    raplJoules,
    raplDeviationPct: deviationPct,
    co2GramsPerQuery,
    rowsReturned: result.rows.length,
    generatedSql: result.sql,
  };
}

// ── Log Result to Database ────────────────────────────────────
export async function logResult(
  params: ExperimentParams,
  reading: EnergyReading,
  cacheHit: boolean = false
): Promise<void> {

  // Fetch metadata separately first
  const meta = await pool.query(`
    SELECT
      current_setting('server_version')    AS pg_version,
      PostGIS_Version()                    AS postgis_version,
      (SELECT COUNT(*)::int FROM vehicles) AS dataset_size
  `);

  const { pg_version, postgis_version, dataset_size } = meta.rows[0];

  // Now insert with all values as parameters
  await pool.query(`
    INSERT INTO query_log (
      test_case, method, run_number,
      cache_state, index_present,
      execution_ms, cpu_percent,
      p_idle_watts, p_max_watts, p_active_watts,
      estimated_joules, rapl_joules, rapl_deviation_pct,
      co2_grams_per_query,
      rows_returned, generated_sql,
      environment, cache_hit,
      postgres_version, postgis_version, dataset_size
    ) VALUES (
      $1, $2, $3, $4, $5,
      $6, $7, $8, $9, $10,
      $11, $12, $13, $14,
      $15, $16, $17, $18,
      $19, $20, $21
    )
  `, [
    params.testCase,
    params.method,
    params.runNumber,
    params.cacheState,
    params.indexPresent,
    reading.executionMs,
    reading.cpuPercent,
    P_IDLE_WATTS,
    P_MAX_WATTS,
    reading.pActiveWatts,
    reading.estimatedJoules,
    reading.raplJoules,
    reading.raplDeviationPct,
    reading.co2GramsPerQuery,
    reading.rowsReturned,
    reading.generatedSql,
    ENVIRONMENT,
    cacheHit,
    pg_version,
    postgis_version,
    dataset_size,
  ]);
}