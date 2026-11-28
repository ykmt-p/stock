import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ErrorBody, ErrorCode } from '../shared/types';

export class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: ErrorCode,
    message: string,
    readonly extra: Partial<ErrorBody['error']> = {},
  ) {
    super(message);
  }
}

export const errorResponse = (c: Context, e: ApiError) =>
  c.json<ErrorBody>({ error: { code: e.code, message: e.message, ...e.extra } }, e.status);
