import { Router } from 'express';
import {
  runTestCase, runAllTestCases,
  getResults, getResultsByTestCase,
  getEnergyWaste, getCO2Projection,
  clearResults,
} from '../controllers/experiment.controller';

const router = Router();

router.post('/run/:testCase',    runTestCase);
router.post('/run-all',          runAllTestCases);
router.get('/results',           getResults);
router.get('/results/:testCase', getResultsByTestCase);
router.get('/waste',             getEnergyWaste);
router.get('/co2',               getCO2Projection);
router.delete('/results',        clearResults);

export default router;