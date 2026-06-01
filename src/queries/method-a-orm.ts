import { prisma } from '../config/database';
import redisClient from '../config/redis';

// Fixed query origin point — Gulshan, Dhaka
const USER_LAT = 23.8103;
const USER_LNG = 90.4125;

// ── TC1: Find 5 nearest available vehicles within 500m ────────
export async function tc1_orm(): Promise<{ rows: any[]; sql: string }> {
  const rows = await prisma.$queryRaw<any[]>`
    SELECT
      id,
      vehicle_code,
      vehicle_type,
      status,
      ST_Distance(
        location::geography,
        ST_MakePoint(${USER_LNG}, ${USER_LAT})::geography
      ) AS distance_meters
    FROM vehicles
    WHERE status = 'available'
    ORDER BY distance_meters ASC
    LIMIT 5
  `;
  // ⚠️ No ST_DWithin = no GIST index = full sequential scan of 1M rows
  return {
    rows,
    sql: `SELECT ... FROM vehicles WHERE status='available' ORDER BY ST_Distance() LIMIT 5 [NO INDEX]`
  };
}

// ── TC2: Count all available vehicles within 1km ──────────────
export async function tc2_orm(): Promise<{ rows: any[]; sql: string }> {
  const rows = await prisma.$queryRaw<any[]>`
    SELECT COUNT(*) AS vehicle_count
    FROM vehicles
    WHERE status = 'available'
      AND ST_Distance(
        location::geography,
        ST_MakePoint(${USER_LNG}, ${USER_LAT})::geography
      ) <= 1000
  `;
  return {
    rows,
    sql: `SELECT COUNT(*) FROM vehicles WHERE ST_Distance() <= 1000 [FULL SCAN]`
  };
}

// ── TC3: No-index control (same as TC1 without GIST) ─────────
export async function tc3_orm(): Promise<{ rows: any[]; sql: string }> {
  // Same query as TC1 — index is dropped externally before running
  const rows = await prisma.$queryRaw<any[]>`
    SELECT
      id,
      vehicle_code,
      vehicle_type,
      ST_Distance(
        location::geography,
        ST_MakePoint(${USER_LNG}, ${USER_LAT})::geography
      ) AS distance_meters
    FROM vehicles
    WHERE status = 'available'
    ORDER BY distance_meters ASC
    LIMIT 5
  `;
  return {
    rows,
    sql: `SELECT ... FROM vehicles ORDER BY ST_Distance() LIMIT 5 [INDEX DROPPED]`
  };
}

// ── TC4: N+1 Anti-pattern — 100 users, find nearest each ─────
export async function tc4_orm(): Promise<{ rows: any[]; sql: string }> {
  // Step 1: Fetch 100 users — 1 query
  const users = await prisma.$queryRaw<any[]>`
    SELECT id, user_code,
      ST_X(location) AS lng,
      ST_Y(location) AS lat
    FROM users
    LIMIT 100
  `;

  // Step 2: For each user, fire a separate query — 100 more queries
  // This is the N+1 anti-pattern
  const results: any[] = [];
  for (const user of users) {
    const nearest = await prisma.$queryRaw<any[]>`
      SELECT
        id,
        vehicle_code,
        vehicle_type,
        ST_Distance(
          location::geography,
          ST_MakePoint(${user.lng}, ${user.lat})::geography
        ) AS distance_meters
      FROM vehicles
      WHERE status = 'available'
      ORDER BY distance_meters ASC
      LIMIT 1
    `;
    if (nearest.length > 0) {
      results.push({ user_id: user.id, nearest: nearest[0] });
    }
  }
  // Total: 101 queries, 101 CPU spikes
  return {
    rows: results,
    sql: `1 user query + 100 separate nearest vehicle queries [N+1 ANTI-PATTERN]`
  };
}

// ── TC5: Polygon geo-fence — vehicles inside Gulshan zone ─────
export async function tc5_orm(): Promise<{ rows: any[]; sql: string }> {
  const rows = await prisma.$queryRaw<any[]>`
    SELECT v.id, v.vehicle_code, v.vehicle_type, v.status
    FROM vehicles v, zones z
    WHERE z.zone_name = 'Gulshan'
      AND v.status = 'available'
      AND ST_Within(v.location, z.boundary)
  `;
  return {
    rows,
    sql: `SELECT ... FROM vehicles, zones WHERE ST_Within() [NO EXPLICIT INDEX HINT]`
  };
}

// ── TC6: With Redis cache ─────────────────────────────────────
export async function tc6_orm(): Promise<{ rows: any[]; sql: string; cacheHit: boolean }> {
  const cacheKey = `tc6:nearest:${USER_LAT}:${USER_LNG}`;

  const cached = await redisClient.get(cacheKey);
  if (cached) {
    return {
      rows: JSON.parse(cached),
      sql: 'CACHE HIT — zero DB energy cost',
      cacheHit: true 
    };
  }

  const rows = await prisma.$queryRaw<any[]>`
    SELECT
      id, vehicle_code, vehicle_type,
      ST_Distance(
        location::geography,
        ST_MakePoint(${USER_LNG}, ${USER_LAT})::geography
      ) AS distance_meters
    FROM vehicles
    WHERE status = 'available'
    ORDER BY distance_meters ASC
    LIMIT 5
  `;

  await redisClient.setEx(cacheKey, 30, JSON.stringify(rows));

  return {
    rows,
    sql: 'CACHE MISS — ORM full scan + cached 30s',
    cacheHit: false     
  };
}

// ── TC7: Concurrent load — 10 simultaneous users ─────────────
export async function tc7_orm(): Promise<{ rows: any[]; sql: string }> {

  const userLocations = [
    { lat: 23.8103, lng: 90.4125 },  // Gulshan
    { lat: 23.7461, lng: 90.3742 },  // Dhanmondi
    { lat: 23.7937, lng: 90.3629 },  // Mirpur
    { lat: 23.7272, lng: 90.4093 },  // Motijheel
    { lat: 23.8759, lng: 90.3795 },  // Uttara
    { lat: 23.7643, lng: 90.3888 },  // Farmgate
    { lat: 23.7501, lng: 90.4125 },  // Rampura
    { lat: 23.8200, lng: 90.4200 },  // Badda
    { lat: 23.7800, lng: 90.3500 },  // Pallabi
    { lat: 23.7300, lng: 90.3900 },  // Lalbagh
  ];

  // Fire all 10 simultaneously
  const allResults = await Promise.all(
    userLocations.map(loc =>
      prisma.$queryRaw<any[]>`
        SELECT
          id, vehicle_code, vehicle_type,
          ST_Distance(
            location::geography,
            ST_MakePoint(${loc.lng}, ${loc.lat})::geography
          ) AS distance_meters
        FROM vehicles
        WHERE status = 'available'
        ORDER BY distance_meters ASC
        LIMIT 5
      `
    )
  );

  return {
    rows: allResults.flat(),
    sql: `10 concurrent ORM queries fired simultaneously [PROMISE.ALL]`
  };
}