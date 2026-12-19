import { PrismaClient } from '@prisma/client';
import { env } from './env.js';
import { ApiError } from '../utils/apiError.js';
import { nameCase } from '../utils/nameCase.js';

/**
 * DATABASE_URL with connection-pool settings filled in when it does not set them:
 *  - connection_limit: DB_CONNECTION_LIMIT (default 20). Prisma's own default
 *    is CPUs*2+1, often too small for chat lists, live trips and socket auth at
 *    once. Keep (limit x server instances) below MySQL's max_connections.
 *  - pool_timeout: seconds a query waits for a free connection (default 10).
 * Values already in the URL always win.
 */
export const buildDatabaseUrl = (rawUrl, limitEnv = process.env.DB_CONNECTION_LIMIT) => {
  if (!rawUrl) return rawUrl;
  try {
    const url = new URL(rawUrl);
    const limit = parseInt(limitEnv, 10);
    if (!url.searchParams.has('connection_limit')) {
      url.searchParams.set('connection_limit', String(Number.isFinite(limit) && limit > 0 ? limit : 20));
    }
    if (!url.searchParams.has('pool_timeout')) url.searchParams.set('pool_timeout', '10');
    return url.toString();
  } catch {
    return rawUrl; // unparseable: let Prisma report it as before
  }
};

const prismaClientSingleton = () => {
  const url = buildDatabaseUrl(env.databaseUrl);
  return new PrismaClient({
    log: env.nodeEnv === 'development' ? ['error', 'warn'] : ['error'],
    ...(url ? { datasources: { db: { url } } } : {}),
  }).$extends({
    // Every user name the server reads starts with a capital letter, so API
    // responses, notifications and push messages all show "Bharath", not
    // "bharath". The stored value is not changed.
    result: {
      user: {
        displayName: { needs: { displayName: true }, compute: (user) => nameCase(user.displayName) },
      },
    },
  });
};

const globalForPrisma = globalThis;

export const prisma = globalForPrisma.prisma ?? prismaClientSingleton();

if (env.nodeEnv !== 'production') {
  globalForPrisma.prisma = prisma;
}

export let isDbConnected = false;

export const connectDB = async () => {
  let timerId;
  try {
    const timeoutPromise = new Promise((_, reject) => {
      timerId = setTimeout(() => reject(new Error('Connection timed out (8s)')), 8000);
    });
    await Promise.race([prisma.$connect(), timeoutPromise]);
    isDbConnected = true;
    console.log('✅ Connected to MySQL Database successfully via Prisma');
  } catch (error) {
    isDbConnected = false;
    console.warn(`⚠️ MySQL connection error: ${error.message}`);
    if (!env.isProduction) {
      console.warn('⚠️ MySQL not reachable. Operating in instant in-memory dev mode.');
    }
  } finally {
    if (timerId) clearTimeout(timerId);
  }
};

/** Can't reach / lost the database (not a problem with the query itself). */
const isConnectionError = (err) => {
  if (!err) return false;
  if (err.name === 'PrismaClientInitializationError' || err.name === 'PrismaClientRustPanicError') return true;
  // P1xxx = connection / server errors (P1001 can't reach server, P1008 timeout, P1017 connection closed).
  if (typeof err.code === 'string' && err.code.startsWith('P1')) return true;
  // P2024 = timed out fetching a connection from the pool.
  if (err.code === 'P2024') return true;
  return ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENOTFOUND', 'PROTOCOL_CONNECTION_LOST'].includes(err.code);
};

const DB_TIMEOUT_MS = 8000;
const DB_UNAVAILABLE_MESSAGE = 'The database is not responding right now. Please try again in a moment.';

/**
 * Runs a DB operation with a timeout so a request can never hang.
 *
 * If the database is unreachable, times out or the connection fails, this
 * throws `ApiError(503)` with a clear message. It never substitutes sample /
 * mock data, in any environment, so clients always see either real data or
 * a real error. Callers that want a soft fallback must catch the error
 * themselves and decide explicitly.
 *
 * Errors raised by the operation itself (ApiError, Prisma query errors such
 * as P2002 / P2025) are passed through unchanged.
 */
export const withDbTimeout = async (dbOperation, timeoutMs = DB_TIMEOUT_MS) => {
  // If an earlier call found the database offline, check quickly whether it
  // is back before making the caller wait for the full timeout.
  if (!isDbConnected) {
    let probeTimer;
    try {
      const probeTimeout = new Promise((_, reject) => {
        probeTimer = setTimeout(() => reject(new Error('Probe timeout')), 2000);
      });
      await Promise.race([prisma.$queryRawUnsafe('SELECT 1'), probeTimeout]);
      isDbConnected = true;
      console.log('✅ MySQL connection is available again.');
    } catch (err) {
      console.warn('⚠️ [DB UNAVAILABLE]:', err.message);
      throw new ApiError(503, DB_UNAVAILABLE_MESSAGE);
    } finally {
      if (probeTimer) clearTimeout(probeTimer);
    }
  }

  let timeoutTimer;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutTimer = setTimeout(
      () => reject(new Error(`Database operation timed out after ${timeoutMs}ms`)),
      timeoutMs
    );
  });

  try {
    const result = await Promise.race([dbOperation(), timeoutPromise]);
    isDbConnected = true;
    return result;
  } catch (err) {
    if (err instanceof ApiError) throw err;

    if (err?.message?.startsWith('Database operation timed out')) {
      // One slow query doesn't mean the connection is gone; keep it marked up.
      console.warn('⚠️ [DB TIMEOUT]:', err.message);
      throw new ApiError(503, DB_UNAVAILABLE_MESSAGE);
    }

    if (isConnectionError(err)) {
      isDbConnected = false;
      console.warn('⚠️ [DB CONNECTION ERROR]:', err.message);
      throw new ApiError(503, DB_UNAVAILABLE_MESSAGE);
    }

    // Query errors (P2xxx) and bugs in the operation keep their own error,
    // so they are reported accurately instead of as "database down".
    throw err;
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
  }
};
