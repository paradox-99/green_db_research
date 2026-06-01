import { Router } from 'express';
import experimentRoutes from './experiment.routes';
import seederRoutes from './seeder.routes';

const router = Router();

router.use('/experiment', experimentRoutes);
router.use('/seeder', seederRoutes);

// API overview
router.get('/', (req, res) => {
  res.json({
    message: '🌱 Green DB Research API',
    version: '1.0.0',
    endpoints: {
      seeder: {
        'POST /api/seeder/seed':   'Generate 1M vehicle locations',
        'GET  /api/seeder/count':  'Count current vehicle rows',
        'DELETE /api/seeder/clear':'Clear all vehicle data',
      },
      experiment: {
        'POST /api/experiment/run/:testCase': 'Run a specific test case (tc1 - tc7)',
        'POST /api/experiment/run-all':       'Run all test cases',
        'GET  /api/experiment/results':       'Get all logged results',
        'GET  /api/experiment/results/:testCase': 'Get results for one test case',
        'DELETE /api/experiment/results':     'Clear result logs',
      },
    },
  });
});

export default router;