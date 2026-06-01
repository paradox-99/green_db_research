import { pool } from '../config/database';
import redisClient from '../config/redis';

const USER_LAT = 23.8103;
const USER_LNG = 90.4125;

// ── TC1: KNN operator — guaranteed GIST index usage ───────────
export async function tc1_raw(): Promise<{ rows: any[]; sql: string }> {
  const sql = `
    SELECT
      id, vehicle_code, vehicle_type,
      ROUND(ST_Distance(
        location::geography,
        ST_MakePoint($1, $2)::geography
      )::numeric, 2) AS distance_meters
    FROM vehicles
    WHERE status = 'available'
    ORDER BY location <-> ST_SetSRID(ST_MakePoint($1, $2), 4326)
    LIMIT 5
  `;
  const result = await pool.query(sql, [USER_LNG, USER_LAT]);
  return { rows: result.rows, sql: sql.trim() };
}

// ── TC2: COUNT within 1km using KNN-friendly approach ─────────
export async function tc2_raw(): Promise<{ rows: any[]; sql: string }> {
  const sql = `
    SELECT COUNT(*) AS vehicle_count
    FROM vehicles
    WHERE status = 'available'
      AND ST_DWithin(
        location::geography,
        ST_MakePoint($1, $2)::geography,
        1000
      )
  `;
  const result = await pool.query(sql, [USER_LNG, USER_LAT]);
  return { rows: result.rows, sql: sql.trim() };
}

// ── TC3: No-index control — KNN without GIST ──────────────────
export async function tc3_raw(): Promise<{ rows: any[]; sql: string }> {
  const sql = `
    SELECT
      id, vehicle_code, vehicle_type,
      ROUND(ST_Distance(
        location::geography,
        ST_MakePoint($1, $2)::geography
      )::numeric, 2) AS distance_meters
    FROM vehicles
    WHERE status = 'available'
    ORDER BY location <-> ST_SetSRID(ST_MakePoint($1, $2), 4326)
    LIMIT 5
  `;
  const result = await pool.query(sql, [USER_LNG, USER_LAT]);
  return { rows: result.rows, sql: `TC3 RAW — index dropped externally` };
}

// ── TC4: LATERAL JOIN with KNN ────────────────────────────────
export async function tc4_raw(): Promise<{ rows: any[]; sql: string }> {
  const sql = `
    SELECT
      u.id        AS user_id,
      u.user_code,
      nearest.id          AS vehicle_id,
      nearest.vehicle_code,
      nearest.vehicle_type,
      ROUND(nearest.distance_meters::numeric, 2) AS distance_meters
    FROM users u
    CROSS JOIN LATERAL (
      SELECT
        v.id,
        v.vehicle_code,
        v.vehicle_type,
        ST_Distance(
          v.location::geography,
          u.location::geography
        ) AS distance_meters
      FROM vehicles v
      WHERE v.status = 'available'
      ORDER BY v.location <-> u.location
      LIMIT 1
    ) AS nearest
    LIMIT 100
  `;
  const result = await pool.query(sql);
  return { rows: result.rows, sql: sql.trim() };
}

// ── TC5: Polygon geo-fence ────────────────────────────────────
export async function tc5_raw(): Promise<{ rows: any[]; sql: string }> {
  const sql = `
    SELECT
      v.id, v.vehicle_code, v.vehicle_type,
      ROUND(ST_Distance(
        v.location::geography,
        ST_Centroid(z.boundary)::geography
      )::numeric, 2) AS dist_from_center
    FROM vehicles v
    JOIN zones z ON z.zone_name = 'Gulshan'
    WHERE v.status = 'available'
      AND ST_Within(v.location, z.boundary)
    ORDER BY v.location <-> ST_Centroid(z.boundary)
    LIMIT 100
  `;
  const result = await pool.query(sql);
  return { rows: result.rows, sql: sql.trim() };
}

// ── TC6: Redis cached query ───────────────────────────────────
export async function tc6_raw(): Promise<{ rows: any[]; sql: string; cacheHit: boolean }> {
  const cacheKey = `tc6:raw:${USER_LAT}:${USER_LNG}`;

  const cached = await redisClient.get(cacheKey);
  if (cached) {
    return {
      rows: JSON.parse(cached),
      sql: 'CACHE HIT — zero DB energy cost',
      cacheHit: true                          
    };
  }

  const sql = `
    SELECT id, vehicle_code, vehicle_type,
      ROUND(ST_Distance(
        location::geography,
        ST_MakePoint($1, $2)::geography
      )::numeric, 2) AS distance_meters
    FROM vehicles
    WHERE status = 'available'
    ORDER BY location <-> ST_SetSRID(ST_MakePoint($1, $2), 4326)
    LIMIT 5
  `;

  const result = await pool.query(sql, [USER_LNG, USER_LAT]);
  await redisClient.setEx(cacheKey, 30, JSON.stringify(result.rows));

  return {
    rows: result.rows,
    sql: 'CACHE MISS — Raw KNN query + cached 30s',
    cacheHit: false                           
  };
}

// ── TC7: Concurrent load — 10 simultaneous KNN queries ───────
export async function tc7_raw(): Promise<{ rows: any[]; sql: string }> {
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

  const sql = `
    SELECT
      id, vehicle_code, vehicle_type,
      ROUND(ST_Distance(
        location::geography,
        ST_MakePoint($1, $2)::geography
      )::numeric, 2) AS distance_meters
    FROM vehicles
    WHERE status = 'available'
    ORDER BY location <-> ST_SetSRID(ST_MakePoint($1, $2), 4326)
    LIMIT 5
  `;

  const allResults = await Promise.all(
    userLocations.map(loc =>
      pool.query(sql, [loc.lng, loc.lat])
    )
  );

  return {
    rows: allResults.flatMap(r => r.rows),
    sql: `10 concurrent KNN queries [PROMISE.ALL]`
  };
}