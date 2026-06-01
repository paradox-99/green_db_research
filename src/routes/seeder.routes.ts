import { Router } from 'express';
import {
  seedVehicles,
  getVehicleCount,
  clearVehicles,
} from '../controllers/seeder.controller';

const router = Router();

router.post('/seed',   seedVehicles);
router.get('/count',   getVehicleCount);
router.delete('/clear', clearVehicles);

export default router;