import type {
  ApiError,
  AutocompleteRequest,
  AutocompleteResponse,
  CompareRequest,
  CompareResponse,
  ResolvePlaceRequest,
  ResolvePlaceResponse,
} from "../shared/types.ts";

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError; aborted?: true };

function isApiError(value: unknown): value is ApiError {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.code === "string" &&
    typeof candidate.message === "string" &&
    typeof candidate.retryable === "boolean"
  );
}

async function postJson<TRequest, TResponse>(
  path: string,
  payload: TRequest,
  signal?: AbortSignal,
): Promise<ApiResult<TResponse>> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(20_000)])
        : AbortSignal.timeout(20_000),
    });
  } catch (err) {
    if (signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) {
      return {
        ok: false,
        aborted: true,
        error: {
          code: "UPSTREAMS_UNAVAILABLE",
          message: "Request was cancelled.",
          retryable: true,
        },
      };
    }
    return {
      ok: false,
      error: {
        code: "UPSTREAMS_UNAVAILABLE",
        message: "Could not reach the Walk-or-Wait service. Check your connection and try again.",
        retryable: true,
      },
    };
  }

  let parsedBody: unknown = null;
  try {
    parsedBody = await response.json();
  } catch {
    if (signal?.aborted) {
      return {
        ok: false,
        aborted: true,
        error: {
          code: "UPSTREAMS_UNAVAILABLE",
          message: "Request was cancelled.",
          retryable: true,
        },
      };
    }
    parsedBody = null;
  }

  if (signal?.aborted) {
    return {
      ok: false,
      aborted: true,
      error: {
        code: "UPSTREAMS_UNAVAILABLE",
        message: "Request was cancelled.",
        retryable: true,
      },
    };
  }

  if (!response.ok) {
    if (isApiError(parsedBody)) {
      return { ok: false, error: parsedBody };
    }
    const statusMessage =
      response.status === 429
        ? "Too many checks right now. Wait a moment and try again."
        : response.status >= 500
          ? "The travel comparison service is temporarily unavailable. Try again shortly."
          : "Could not process that trip request. Check your locations and try again.";
    return {
      ok: false,
      error: {
        code:
          response.status === 429
            ? "RATE_LIMITED"
            : response.status >= 500
              ? "UPSTREAMS_UNAVAILABLE"
              : "VALIDATION_ERROR",
        message: statusMessage,
        retryable: response.status === 429 || response.status >= 500,
      },
    };
  }

  if (typeof parsedBody !== "object" || parsedBody === null) {
    return {
      ok: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "Received an unexpected response from the travel service.",
        retryable: true,
      },
    };
  }

  return { ok: true, data: parsedBody as TResponse };
}

export function fetchAutocomplete(
  request: AutocompleteRequest,
  signal?: AbortSignal,
): Promise<ApiResult<AutocompleteResponse>> {
  return postJson<AutocompleteRequest, AutocompleteResponse>(
    "/api/places/autocomplete",
    request,
    signal,
  );
}

export function resolvePlace(
  request: ResolvePlaceRequest,
  signal?: AbortSignal,
): Promise<ApiResult<ResolvePlaceResponse>> {
  return postJson<ResolvePlaceRequest, ResolvePlaceResponse>(
    "/api/places/resolve",
    request,
    signal,
  );
}

export function compareTrip(
  request: CompareRequest,
  signal?: AbortSignal,
): Promise<ApiResult<CompareResponse>> {
  return postJson<CompareRequest, CompareResponse>("/api/compare", request, signal);
}
