import { ApiError } from '../utils/apiError.js';
import { env } from '../config/env.js';

/** Stable machine-readable code for clients when the thrower did not set one. */
const defaultCode = (status) =>
  ({
    400: 'BAD_REQUEST',
    401: 'UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
    409: 'CONFLICT',
    413: 'PAYLOAD_TOO_LARGE',
    429: 'RATE_LIMITED',
    503: 'SERVICE_UNAVAILABLE',
  })[status] || (status >= 500 ? 'INTERNAL_ERROR' : 'ERROR');

export const errorHandler = (err, req, res, next) => {
  let error = err;
  let details;

  // Handle Zod Validation Errors
  if (err.name === 'ZodError') {
    const issues = err.issues || err.errors || [];
    const primaryMessage = issues[0]?.message || 'Validation failed';
    error = new ApiError(400, primaryMessage, [], '', 'VALIDATION_ERROR');
    details = issues.slice(0, 10).map((i) => ({ field: (i.path || []).join('.'), message: i.message }));
  }

  // Handle Prisma Known Request Errors
  if (typeof err.code === 'string' && /^P[0-9]{4}$/.test(err.code)) {
    switch (err.code) {
      case 'P2002': {
        const fields = err.meta?.target ? ` (${Array.isArray(err.meta.target) ? err.meta.target.join(', ') : err.meta.target})` : '';
        // Column/index names are internal: only show them outside production.
        error = new ApiError(409, env.isProduction ? 'This record already exists' : `Unique constraint violation: Duplicate value for field${fields}`, [], '', 'DUPLICATE');
        break;
      }
      case 'P2025':
        error = new ApiError(404, err.meta?.cause || 'Record not found');
        break;
      case 'P2003':
        error = new ApiError(400, 'Foreign key constraint failed');
        break;
      case 'P2034': // write conflict / deadlock: safe for the client to retry
        error = new ApiError(409, 'This was changed by another request at the same time. Please try again.', [], '', 'CONCURRENT_UPDATE');
        break;
      default:
        error = new ApiError(
          500,
          env.isProduction ? 'Database operation failed' : `Database error: ${err.message}`
        );
        break;
    }
  }

  // Handle JWT errors
  if (err.name === 'JsonWebTokenError') {
    error = new ApiError(401, 'Invalid authentication token');
  } else if (err.name === 'TokenExpiredError') {
    error = new ApiError(401, 'Authentication token has expired');
  }

  // Fallback to standard ApiError if not already one
  if (!(error instanceof ApiError)) {
    const statusCode = error.statusCode || 500;
    const message =
      env.isProduction && statusCode >= 500
        ? 'Internal Server Error'
        : error.message || 'Internal Server Error';
    error = new ApiError(statusCode, message, [], err.stack);
  }

  const statusCode = Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
  const code = error.code || defaultCode(statusCode);

  // Server faults are logged (method + path only: no query string, body or headers,
  // which can hold tokens, OTPs or personal data).
  if (statusCode >= 500) {
    console.error(`[Error] ${req.method} ${req.baseUrl || ''}${req.path} -> ${statusCode}: ${err.message}`, env.isProduction ? '' : err.stack);
  }

  // Existing fields (success, statusCode, message, code, data) are kept for the
  // mobile/admin clients; `error` is the additive structured form.
  const response = {
    success: false,
    statusCode,
    message: error.message,
    code,
    ...(error.data && { data: error.data }),
    error: { code, ...(details && { details }) },
    ...(env.nodeEnv === 'development' && { stack: error.stack }),
  };

  res.status(statusCode).json(response);
};
