import { prisma } from '../config/database';
import redisClient from '../config/redis';

const USER_LAT = 23.8103;
const USER_LNG = 90.4125;

// ── TC1: ST_DWithin via $queryRaw — GIST index activated ──────
export async function tc1_hybrid(): Promise<{ rows: any[]; sql: string }> {
  const rows = await prisma.$queryRaw<any[]>`
    SELECT
      id, vehicle_code, vehicle_type,
      ROUND(ST_Distance(
        location::geography,
        ST_MakePoint(${USER_LNG}, ${USER_LAT})::geography
      )::numeric, 2) AS distance_meters
    FROM vehicles
    WHERE status = 'available'
    ORDER BY location <-> ST_SetSRID(ST_MakePoint(${USER_LNG}, ${USER_LAT}), 4326)
    LIMIT 5
  `;
  return {
    rows,
    sql: `Hybrid TC1 — KNN operator with GIST index`
  };
}

// ── TC2: COUNT with ST_DWithin ────────────────────────────────
export async function tc2_hybrid(): Promise<{ rows: any[]; sql: string }> {
  const rows = await prisma.$queryRaw<any[]>`
    SELECT COUNT(*) AS vehicle_count
    FROM vehicles
    WHERE status = 'available'
      AND ST_DWithin(
        location::geography,
        ST_MakePoint(${USER_LNG}, ${USER_LAT})::geography,
        1000
      )
  `;
  return {
    rows,
    sql: `Prisma $queryRaw COUNT with ST_DWithin 1km`
  };
}

// ── TC3: No-index control ─────────────────────────────────────
export async function tc3_hybrid(): Promise<{ rows: any[]; sql: string }> {
  const rows = await prisma.$queryRaw<any[]>`
    SELECT id, vehicle_code, vehicle_type,
      ST_Distance(
        location::geography,
        ST_MakePoint(${USER_LNG}, ${USER_LAT})::geography
      ) AS distance_meters
    FROM vehicles
    WHERE status = 'available'
      AND ST_DWithin(
        location::geography,
        ST_MakePoint(${USER_LNG}, ${USER_LAT})::geography,
        500
      )
    ORDER BY distance_meters ASC
    LIMIT 5
  `;
  return {
    rows,
    sql: `Hybrid TC3 — index dropped externally`
  };
}

// ── TC4: Batch query instead of N+1 ──────────────────────────
export async function tc4_hybrid(): Promise<{ rows: any[]; sql: string }> {
  // Fetch users first
  const users = await prisma.$queryRaw<any[]>`
    SELECT id, ST_X(location) AS lng, ST_Y(location) AS lat
    FROM users LIMIT 100
  `;

  // Single batch query using ANY() instead of N+1 loop
  const rows = await prisma.$queryRaw<any[]>`
    SELECT DISTINCT ON (u.id)
      u.id AS user_id,
      v.id AS vehicle_id,
      v.vehicle_code,
      ST_Distance(
        v.location::geography,
        u.location::geography
      ) AS distance_meters
    FROM users u
    JOIN vehicles v ON ST_DWithin(
      v.location::geography,
      u.location::geography,
      500
    )
    WHERE v.status = 'available'
    ORDER BY u.id, distance_meters ASC
    LIMIT 100
  `;
  return {
    rows,
    sql: `Hybrid TC4 — DISTINCT ON with spatial JOIN (2 queries total)`
  };
}

// ── TC5: Polygon with explicit join ──────────────────────────
export async function tc5_hybrid(): Promise<{ rows: any[]; sql: string }> {
  const rows = await prisma.$queryRaw<any[]>`
    SELECT v.id, v.vehicle_code, v.vehicle_type,
      ST_Distance(
        v.location::geography,
        ST_Centroid(z.boundary)::geography
      ) AS dist_from_center
    FROM vehicles v
    JOIN zones z ON z.zone_name = 'Gulshan'
    WHERE v.status = 'available'
      AND ST_Within(v.location, z.boundary)
    ORDER BY dist_from_center ASC
  `;
  return {
    rows,
    sql: `Hybrid TC5 — explicit JOIN with ST_Within`
  };
}

// ── TC6: With Redis cache ─────────────────────────────────────
export async function tc6_hybrid(): Promise<{ rows: any[]; sql: string; cacheHit: boolean }> {
  const cacheKey = `tc6:hybrid:${USER_LAT}:${USER_LNG}`;

  const cached = await redisClient.get(cacheKey);
  if (cached) {
    return {
      rows: JSON.parse(cached),
      sql: 'CACHE HIT — zero DB energy cost',
      cacheHit: true                          
    };
  }

  const rows = await prisma.$queryRaw<any[]>`
    SELECT id, vehicle_code, vehicle_type,
      ST_Distance(
        location::geography,
        ST_MakePoint(${USER_LNG}, ${USER_LAT})::geography
      ) AS distance_meters
    FROM vehicles
    WHERE status = 'available'
    ORDER BY location <-> ST_SetSRID(ST_MakePoint(${USER_LNG}, ${USER_LAT}), 4326)
    LIMIT 5
  `;

  await redisClient.setEx(cacheKey, 30, JSON.stringify(rows));

  return {
    rows,
    sql: 'CACHE MISS — Hybrid KNN query + cached 30s',
    cacheHit: false                         
  };
}

// ── TC7: Concurrent load ──────────────────────────────────────
export async function tc7_hybrid(): Promise<{ rows: any[]; sql: string }> {
  const userLocations = [
    { lat: 23.8103, lng: 90.4125 },
    { lat: 23.7461, lng: 90.3742 },
    { lat: 23.7937, lng: 90.3629 },
    { lat: 23.7272, lng: 90.4093 },
    { lat: 23.8759, lng: 90.3795 },
    { lat: 23.7643, lng: 90.3888 },
    { lat: 23.7501, lng: 90.4125 },
    { lat: 23.8200, lng: 90.4200 },
    { lat: 23.7800, lng: 90.3500 },
    { lat: 23.7300, lng: 90.3900 },
  ];

  const allResults = await Promise.all(
    userLocations.map(loc =>
      prisma.$queryRaw<any[]>`
        SELECT id, vehicle_code,
          ST_Distance(
            location::geography,
            ST_MakePoint(${loc.lng}, ${loc.lat})::geography
          ) AS distance_meters
        FROM vehicles
        WHERE status = 'available'
          AND ST_DWithin(
            location::geography,
            ST_MakePoint(${loc.lng}, ${loc.lat})::geography,
            500
          )
        ORDER BY distance_meters ASC
        LIMIT 5
      `
    )
  );

  return {
    rows: allResults.flat(),
    sql: `10 concurrent Hybrid queries with ST_DWithin [PROMISE.ALL]`
  };
}