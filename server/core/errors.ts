/**
 * Typed gateway errors. The wire body matches OpenAI's error envelope so the
 * `openai` SDK shows a readable message instead of a parse failure.
 */

export type GatewayErrorCode =
  | "invalid_request_error"
  | "invalid_api_key"
  | "insufficient_quota"
  | "rate_limit_exceeded"
  | "model_not_found"
  | "context_length_exceeded"
  | "permission_denied"
  | "upstream_error"
  | "timeout"
  | "not_configured"
  | "budget_exhausted"
  | "internal_error";

export interface GatewayErrorBody {
  error: {
    message: string;
    code: GatewayErrorCode;
    type: "invalid_request_error" | "authentication_error" | "permission_error" | "rate_limit_error" | "api_error";
    param?: string;
  };
}

const TYPES: Record<GatewayErrorCode, GatewayErrorBody["error"]["type"]> = {
  invalid_request_error: "invalid_request_error",
  invalid_api_key: "authentication_error",
  insufficient_quota: "permission_error",
  rate_limit_exceeded: "rate_limit_error",
  model_not_found: "invalid_request_error",
  context_length_exceeded: "invalid_request_error",
  permission_denied: "permission_error",
  upstream_error: "api_error",
  timeout: "api_error",
  not_configured: "api_error",
  budget_exhausted: "permission_error",
  internal_error: "api_error",
};

export class GatewayError extends Error {
  readonly code: GatewayErrorCode;
  readonly status: number;
  readonly param?: string;

  constructor(code: GatewayErrorCode, message: string, status: number, param?: string) {
    super(message);
    this.name = "GatewayError";
    this.code = code;
    this.status = status;
    this.param = param;
  }

  toBody(): GatewayErrorBody {
    return {
      error: {
        message: this.message,
        code: this.code,
        type: TYPES[this.code],
        ...(this.param ? { param: this.param } : {}),
      },
    };
  }

  static badRequest(message: string, param?: string): GatewayError {
    return new GatewayError("invalid_request_error", message, 400, param);
  }

  static unauthorized(message = "Missing or invalid admin token."): GatewayError {
    return new GatewayError("invalid_api_key", message, 401);
  }

  static forbidden(message = "This admin route is not available."): GatewayError {
    return new GatewayError("permission_denied", message, 403);
  }

  static notFound(message: string): GatewayError {
    return new GatewayError("model_not_found", message, 404);
  }

  static tooManyRequests(message: string, retryAfterMs = 0): GatewayError & { retryAfterMs: number } {
    const error = new GatewayError("rate_limit_exceeded", message, 429) as GatewayError & { retryAfterMs: number };
    error.retryAfterMs = retryAfterMs;
    return error;
  }

  static budget(message: string): GatewayError {
    return new GatewayError("budget_exhausted", message, 402);
  }

  static payloadTooLarge(message = "Request body is too large."): GatewayError {
    return new GatewayError("invalid_request_error", message, 413);
  }
}

export function errorResponseBody(error: unknown): { status: number; body: GatewayErrorBody } {
  if (error instanceof GatewayError) return { status: error.status, body: error.toBody() };
  return {
    status: 500,
    body: {
      error: {
        message: "The gateway hit an unexpected error.",
        code: "internal_error",
        type: "api_error",
      },
    },
  };
}
