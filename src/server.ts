import app from './app';
import { connectDB } from './config/database';
import redisClient from './config/redis';
import * as dotenv from 'dotenv';

dotenv.config();

const PORT = process.env.PORT || 3000;

const startServer = async (): Promise<void> => {
  try {
    // Connect to database first
    await connectDB();

    // Connect Redis
    await redisClient.connect();

    // Start Express server
    app.listen(PORT, () => {
      console.log('');
      console.log('🌱 Green DB Research API');
      console.log('─────────────────────────────────');
      console.log(`🚀 Server running on port ${PORT}`);
      console.log(`📡 Health: http://localhost:${PORT}/health`);
      console.log(`🔬 API:    http://localhost:${PORT}/api`);
      console.log('─────────────────────────────────');
    });
  } catch (error) {
    console.error('❌ Failed to start server:', error);
    process.exit(1);
  }
};

startServer();