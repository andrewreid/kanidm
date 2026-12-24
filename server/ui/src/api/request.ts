import * as v from "valibot";

/** No answer from Kanidm. The outcome of a request that makes a change is unknown. */
export class ServerUnreachableError extends Error {
  override name = "ServerUnreachableError";
}

/** Kanidm answered with an error. */
export class ApiError extends Error {
  override name = "ApiError";
  readonly status: number;
  /** Identifies the request in the server's logs. */
  readonly operationId: string | null;

  constructor(status: number, operationId: string | null) {
    super(`The server returned status ${status}`);
    this.status = status;
    this.operationId = operationId;
  }
}

/** Kanidm answered with something that this client does not understand. */
export class InvalidResponseError extends Error {
  override name = "InvalidResponseError";
  readonly operationId: string | null;

  constructor(operationId: string | null, cause: unknown) {
    super("The server returned an unexpected response", { cause });
    this.operationId = operationId;
  }
}

const TIMEOUT_MS = 15_000;

/**
 * Send a request to the HTTP API. The browser adds the session cookie, which scripts can't read.
 *
 * Errors other than those above mean that `signal` was aborted.
 */
export async function request<Schema extends v.GenericSchema>(
  method: "GET" | "POST",
  path: `/v1/${string}`,
  schema: Schema,
  signal?: AbortSignal,
): Promise<v.InferOutput<Schema>> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const unreachable = (cause: unknown): never => {
    signal?.throwIfAborted();
    throw new ServerUnreachableError("The server did not answer", { cause });
  };

  const response = await fetch(path, {
    method,
    headers: { Accept: "application/json" },
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).catch(unreachable);

  // An error is known from here on, even if the connection is lost before the end of the body.
  // Every response from Kanidm has this, so without it the error came from a proxy.
  const operationId = response.headers.get("X-KANIDM-OPID");
  if (response.status >= 500 && !operationId) {
    throw new ServerUnreachableError(`A proxy returned status ${response.status}`);
  }
  if (!response.ok) {
    throw new ApiError(response.status, operationId);
  }

  const text = await response.text().catch(unreachable);
  try {
    return v.parse(schema, JSON.parse(text));
  } catch (cause) {
    throw new InvalidResponseError(operationId, cause);
  }
}
