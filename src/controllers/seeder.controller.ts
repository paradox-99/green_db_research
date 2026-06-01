import { Request, Response, NextFunction } from 'express';
import { pool } from '../config/database';

// GET /api/seeder/count
export const getVehicleCount = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = await pool.query('SELECT COUNT(*) FROM vehicles');
    res.json({
      success: true,
      count: parseInt(result.rows[0].count),
    });
  } catch (error) {
    next(error);
  }
};

// POST /api/seeder/seed
export const seedVehicles = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    // Full seeder logic comes in next step
    res.json({
      success: true,
      message: 'Seeder will be implemented in next step',
    });
  } catch (error) {
    next(error);
  }
};

// DELETE /api/seeder/clear
export const clearVehicles = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    await pool.query('TRUNCATE TABLE vehicles RESTART IDENTITY');
    res.json({
      success: true,
      message: 'All vehicle data cleared',
    });
  } catch (error) {
    next(error);
  }
};