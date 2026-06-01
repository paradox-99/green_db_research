import { Request, Response, NextFunction } from 'express';
import { pool } from '../config/database';
import { runFullExperiment, runSingleTestCase } from '../measurement/runner';

// POST /api/experiment/run-all
export const runAllTestCases = async (
  req: Request, res: Response, next: NextFunction
): Promise<void> => {
  try {
    res.json({
      success: true,
      message: 'Full experiment started. Check server logs for progress.',
      note: 'This will take several hours (30 runs * 7 TCs * 3 methods * 10s cooldown)'
    });
    // Run in background
    runFullExperiment().catch(console.error);
  } catch (error) {
    next(error);
  }
};

// POST /api/experiment/run/:testCase
// Body: { method: 'ORM'|'HYBRID'|'RAW', cacheState: 'COLD'|'WARM', runs: 30 }
export const runTestCase = async (
  req: Request, res: Response, next: NextFunction
): Promise<void> => {
  try {
    const testCase = req.params.testCase as string;
    const { method = 'RAW', cacheState = 'WARM', runs = 30 } = req.body;

    res.json({
      success: true,
      message: `Running ${testCase} with ${method} (${cacheState} cache, ${runs} runs)`,
      note: 'Check server logs for live progress'
    });

    runSingleTestCase(
      testCase.toUpperCase(),
      method.toUpperCase(),
      cacheState,
      runs
    ).catch(console.error);

  } catch (error) {
    next(error);
  }
};

// GET /api/experiment/results
export const getResults = async (
  req: Request, res: Response, next: NextFunction
): Promise<void> => {
  try {
    const result = await pool.query(
      'SELECT * FROM v_energy_summary ORDER BY test_case, method'
    );
    res.json({ success: true, count: result.rowCount, data: result.rows });
  } catch (error) {
    next(error);
  }
};

// GET /api/experiment/results/:testCase
export const getResultsByTestCase = async (
  req: Request, res: Response, next: NextFunction
): Promise<void> => {
  try {
    const testCase = req.params.testCase as string;
    const result = await pool.query(
      'SELECT * FROM v_energy_summary WHERE test_case = $1',
      [testCase.toUpperCase()]
    );
    res.json({ success: true, count: result.rowCount, data: result.rows });
  } catch (error) {
    next(error);
  }
};

// GET /api/experiment/waste
export const getEnergyWaste = async (
  req: Request, res: Response, next: NextFunction
): Promise<void> => {
  try {
    const result = await pool.query('SELECT * FROM v_energy_waste');
    res.json({ success: true, data: result.rows });
  } catch (error) {
    next(error);
  }
};

// GET /api/experiment/co2
export const getCO2Projection = async (
  req: Request, res: Response, next: NextFunction
): Promise<void> => {
  try {
    const result = await pool.query('SELECT * FROM v_co2_projection');
    res.json({ success: true, data: result.rows });
  } catch (error) {
    next(error);
  }
};

// DELETE /api/experiment/results
export const clearResults = async (
  req: Request, res: Response, next: NextFunction
): Promise<void> => {
  try {
    await pool.query('TRUNCATE TABLE query_log RESTART IDENTITY');
    res.json({ success: true, message: 'All results cleared' });
  } catch (error) {
    next(error);
  }
};