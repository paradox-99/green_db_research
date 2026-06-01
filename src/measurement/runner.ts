import { measureQuery, logResult, ExperimentParams } from './energy';
import * as ormQueries    from '../queries/method-a-orm';
import * as hybridQueries from '../queries/method-b-hybrid';
import * as rawQueries    from '../queries/method-c-raw';
import { pool }           from '../config/database';
import redisClient        from '../config/redis';

const TOTAL_RUNS = 30;

// Dhaka coordinates (must match query files)
const USER_LAT = 23.8103;
const USER_LNG = 90.4125;

// ── Drop / Restore GIST index for TC3 ────────────────────────
async function dropIndex(): Promise<void> {
  await pool.query(`DROP INDEX IF EXISTS idx_vehicles_location`);
  await pool.query(`DROP INDEX IF EXISTS idx_vehicles_location_status`);
  console.log('   🗑️  GIST indexes dropped (TC3 ablation)');
}

async function restoreIndex(): Promise<void> {
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_vehicles_location
    ON vehicles USING GIST(location)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_vehicles_location_status
    ON vehicles USING GIST(location)
    WHERE status = 'available'
  `);
  console.log('   ✅ GIST indexes restored');
}

// ── Flush Redis Cache Keys for TC6 ───────────────────────────
async function flushTC6Cache(): Promise<void> {
  await redisClient.del(`tc6:nearest:${USER_LAT}:${USER_LNG}`);
  await redisClient.del(`tc6:hybrid:${USER_LAT}:${USER_LNG}`);
  await redisClient.del(`tc6:raw:${USER_LAT}:${USER_LNG}`);
}

// ── Standard Single TC Runner ─────────────────────────────────
async function runSingleTC(
  testCase:     string,
  method:       string,
  cacheState:   'COLD' | 'WARM',
  indexPresent: boolean,
  queryFn:      () => Promise<{ rows: any[]; sql: string }>,
  totalRuns:    number = TOTAL_RUNS
): Promise<void> {

  console.log(`\n   Running ${testCase} | ${method} | ${cacheState} | Index: ${indexPresent}`);

  for (let run = 1; run <= totalRuns; run++) {
    process.stdout.write(`   Run ${run}/${totalRuns}...`);

    const params: ExperimentParams = {
      testCase,
      method,
      cacheState,
      indexPresent,
      runNumber: run,
    };

    try {
      const reading = await measureQuery(queryFn, params);
      await logResult(params, reading);

      process.stdout.write(
        ` ${reading.executionMs.toFixed(1)}ms | ` +
        `${reading.estimatedJoules.toFixed(4)}J | ` +
        `CPU: ${reading.cpuPercent.toFixed(1)}%\n`
      );

      // Cooldown between runs
      await new Promise(r => setTimeout(r, 10_000));

    } catch (error) {
      console.error(`\n   ❌ Run ${run} failed:`, error);
    }
  }
}

// ── TC6 Special Runner (Redis cache aware) ────────────────────
async function runTC6(
  cacheState: 'COLD' | 'WARM'
): Promise<void> {
  console.log('\n🧪 TC6: Redis cached query');

  const methods = [
    {
      name: 'ORM',
      fn:   ormQueries.tc6_orm    as () => Promise<{ rows: any[]; sql: string; cacheHit: boolean }>
    },
    {
      name: 'HYBRID',
      fn:   hybridQueries.tc6_hybrid as () => Promise<{ rows: any[]; sql: string; cacheHit: boolean }>
    },
    {
      name: 'RAW',
      fn:   rawQueries.tc6_raw    as () => Promise<{ rows: any[]; sql: string; cacheHit: boolean }>
    },
  ];

  for (const { name, fn } of methods) {
    console.log(`\n   Method: ${name} | ${cacheState}`);

    for (let run = 1; run <= TOTAL_RUNS; run++) {

      // Alternating pattern:
      // Odd  runs → flush Redis → cache MISS → hits database
      // Even runs → keep Redis → cache HIT  → served from memory
      if (run % 2 !== 0) {
        await flushTC6Cache();
        process.stdout.write(`   Run ${run}/${TOTAL_RUNS} [MISS]...`);
      } else {
        process.stdout.write(`   Run ${run}/${TOTAL_RUNS} [HIT] ...`);
      }

      const params: ExperimentParams = {
        testCase:     'TC6',
        method:       name,
        cacheState,
        indexPresent: true,
        runNumber:    run,
      };

      try {
        // Capture cacheHit from query result
        let cacheHit = false;

        const wrappedFn = async (): Promise<{ rows: any[]; sql: string }> => {
          const result = await fn();
          cacheHit = result.cacheHit;
          return { rows: result.rows, sql: result.sql };
        };

        const reading = await measureQuery(wrappedFn, params);
        await logResult(params, reading, cacheHit);

        process.stdout.write(
          ` ${reading.executionMs.toFixed(1)}ms | ` +
          `${reading.estimatedJoules.toFixed(4)}J | ` +
          `${cacheHit ? '⚡ Redis' : '🗄️  DB'}\n`
        );

        // Cooldown between runs
        await new Promise(r => setTimeout(r, 10_000));

      } catch (error) {
        console.error(`\n   ❌ Run ${run} failed:`, error);
      }
    }

    // Flush after each method completes
    await flushTC6Cache();
  }
}

// ── Full Experiment Runner ────────────────────────────────────
export async function runFullExperiment(): Promise<void> {
  console.log('\n🔬 Starting Full Experiment');
  console.log('═══════════════════════════════════════════════════');
  console.log('Total: 7 TCs * 3 methods * 2 cache states * 30 runs');
  console.log('Estimated time: ~8-10 hours');
  console.log('═══════════════════════════════════════════════════\n');

  const startTime = Date.now();

  for (const cacheState of ['COLD', 'WARM'] as const) {
    console.log(`\n\n📦 Cache State: ${cacheState}`);
    console.log('───────────────────────────────────────────────────');

    // ── TC1: Nearest 5 vehicles ───────────────────────────────
    console.log('\n🧪 TC1: Nearest 5 vehicles within 500m');
    await runSingleTC('TC1', 'ORM',    cacheState, true, ormQueries.tc1_orm);
    await runSingleTC('TC1', 'HYBRID', cacheState, true, hybridQueries.tc1_hybrid);
    await runSingleTC('TC1', 'RAW',    cacheState, true, rawQueries.tc1_raw);

    // ── TC2: Count within 1km ─────────────────────────────────
    console.log('\n🧪 TC2: Count vehicles within 1km');
    await runSingleTC('TC2', 'ORM',    cacheState, true, ormQueries.tc2_orm);
    await runSingleTC('TC2', 'HYBRID', cacheState, true, hybridQueries.tc2_hybrid);
    await runSingleTC('TC2', 'RAW',    cacheState, true, rawQueries.tc2_raw);

    // ── TC3: No-index ablation ────────────────────────────────
    console.log('\n🧪 TC3: No-index ablation control');
    await dropIndex();
    await runSingleTC('TC3', 'ORM',    cacheState, false, ormQueries.tc3_orm);
    await runSingleTC('TC3', 'HYBRID', cacheState, false, hybridQueries.tc3_hybrid);
    await runSingleTC('TC3', 'RAW',    cacheState, false, rawQueries.tc3_raw);
    await restoreIndex();

    // ── TC4: N+1 vs LATERAL JOIN ──────────────────────────────
    console.log('\n🧪 TC4: N+1 vs LATERAL JOIN (100 users)');
    await runSingleTC('TC4', 'ORM',    cacheState, true, ormQueries.tc4_orm);
    await runSingleTC('TC4', 'HYBRID', cacheState, true, hybridQueries.tc4_hybrid);
    await runSingleTC('TC4', 'RAW',    cacheState, true, rawQueries.tc4_raw);

    // ── TC5: Polygon geo-fence ────────────────────────────────
    console.log('\n🧪 TC5: Polygon geo-fence (Gulshan zone)');
    await runSingleTC('TC5', 'ORM',    cacheState, true, ormQueries.tc5_orm);
    await runSingleTC('TC5', 'HYBRID', cacheState, true, hybridQueries.tc5_hybrid);
    await runSingleTC('TC5', 'RAW',    cacheState, true, rawQueries.tc5_raw);

    // ── TC6: Redis cached ─────────────────────────────────────
    await runTC6(cacheState);

    // ── TC7: Concurrent load ──────────────────────────────────
    console.log('\n🧪 TC7: Concurrent load (10 simultaneous users)');
    await runSingleTC('TC7', 'ORM',    cacheState, true, ormQueries.tc7_orm);
    await runSingleTC('TC7', 'HYBRID', cacheState, true, hybridQueries.tc7_hybrid);
    await runSingleTC('TC7', 'RAW',    cacheState, true, rawQueries.tc7_raw);
  }

  const totalTime = Date.now() - startTime;
  const hours     = Math.floor(totalTime / 3_600_000);
  const minutes   = Math.floor((totalTime % 3_600_000) / 60_000);

  console.log('\n\n═══════════════════════════════════════════════════');
  console.log('✅ Full experiment complete!');
  console.log(`⏱️  Total time: ${hours}h ${minutes}m`);
  console.log('📊 Energy summary:  SELECT * FROM v_energy_summary;');
  console.log('📊 Energy waste:    SELECT * FROM v_energy_waste;');
  console.log('📊 CO2 projection:  SELECT * FROM v_co2_projection;');
  console.log('═══════════════════════════════════════════════════\n');
}

// ── Run Single Test Case (for API endpoint) ───────────────────
export async function runSingleTestCase(
  testCase:   string,
  method:     string,
  cacheState: 'COLD' | 'WARM' = 'WARM',
  runs:       number = TOTAL_RUNS
): Promise<void> {

  // TC6 has special Redis handling
  if (testCase === 'TC6') {
    await runTC6(cacheState);
    return;
  }

  const queryMap: Record<string, Record<string, () => Promise<any>>> = {
    TC1: { ORM: ormQueries.tc1_orm, HYBRID: hybridQueries.tc1_hybrid, RAW: rawQueries.tc1_raw },
    TC2: { ORM: ormQueries.tc2_orm, HYBRID: hybridQueries.tc2_hybrid, RAW: rawQueries.tc2_raw },
    TC3: { ORM: ormQueries.tc3_orm, HYBRID: hybridQueries.tc3_hybrid, RAW: rawQueries.tc3_raw },
    TC4: { ORM: ormQueries.tc4_orm, HYBRID: hybridQueries.tc4_hybrid, RAW: rawQueries.tc4_raw },
    TC5: { ORM: ormQueries.tc5_orm, HYBRID: hybridQueries.tc5_hybrid, RAW: rawQueries.tc5_raw },
    TC7: { ORM: ormQueries.tc7_orm, HYBRID: hybridQueries.tc7_hybrid, RAW: rawQueries.tc7_raw },
  };

  const queryFn = queryMap[testCase]?.[method];
  if (!queryFn) {
    throw new Error(`Invalid testCase: ${testCase} or method: ${method}`);
  }

  if (testCase === 'TC3') await dropIndex();

  await runSingleTC(
    testCase,
    method,
    cacheState,
    testCase !== 'TC3',
    queryFn,
    runs
  );

  if (testCase === 'TC3') await restoreIndex();
}