import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

const dbHost = process.env.DB_HOST || 'localhost';
const isLocalHost = ['localhost', '127.0.0.1', '::1'].includes(dbHost);
const useSsl =
  process.env.DB_SSL === 'true' || (!isLocalHost && process.env.DB_SSL !== 'false');

const dbPort = Number.parseInt(process.env.DB_PORT, 10) || (useSsl ? 4000 : 3306);

const pool = mysql.createPool({
  host: dbHost,
  port: dbPort,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || 'freshbite_db',
  ...(useSsl
    ? {
        ssl: {
          minVersion: 'TLSv1.2',
          rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false',
        },
      }
    : {}),
  waitForConnections: true,
  connectionLimit: Number.parseInt(process.env.DB_CONNECTION_LIMIT, 10) || 20,
  queueLimit: Number.parseInt(process.env.DB_QUEUE_LIMIT, 10) || 100,
  connectTimeout: Number.parseInt(process.env.DB_CONNECT_TIMEOUT_MS, 10) || 10000,
  enableKeepAlive: true,
  keepAliveInitialDelay: 0,
});

// Test DB Connection on Startup
(async () => {
  try {
    const connection = await pool.getConnection();
    console.log(`Successfully connected to MySQL pool (${dbHost}:${dbPort}).`);
    connection.release();
  } catch (error) {
    console.error('Database connection failed:', error.message);
  }
})();

export default pool;