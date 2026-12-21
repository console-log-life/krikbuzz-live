import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../util/errors.js';
import { logger } from '../util/logger.js';

/** Every error leaves the API as { error: { code, message } }. */
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof AppError) {
    res.status(err.status).json({
      error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'validation_error',
        message: 'Request body failed validation.',
        details: err.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      },
    });
    return;
  }

  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: { code: 'invalid_json', message: 'Request body is not valid JSON.' } });
    return;
  }

  // Body parser rejections: a body over the 64 KB limit, an unsupported
  // encoding, and so on. These are the caller's problem, not a server fault,
  // and they leave as the same error shape as everything else.
  const bodyError = err as { status?: number; statusCode?: number; type?: string };
  const status = Number(bodyError.status ?? bodyError.statusCode ?? 0);
  if (bodyError.type && status >= 400 && status < 500) {
    const code = status === 413 ? 'payload_too_large' : 'bad_request';
    const message =
      status === 413 ? 'Request body is larger than the 64 KB limit.' : 'Request body was rejected.';
    res.status(status).json({ error: { code, message } });
    return;
  }

  logger.error('unhandled error', { message: (err as Error)?.message, stack: (err as Error)?.stack });
  res.status(500).json({ error: { code: 'internal_error', message: 'Something went wrong.' } });
};

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({
    error: { code: 'not_found', message: `No route for ${req.method} ${req.path}.` },
  });
};
