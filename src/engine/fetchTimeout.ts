/**
 * One place for per-request time limits.
 *
 * The website runs on a serverless host with a hard time limit per audit, so it keeps short limits
 * (the default). The CLI runs on the user's own computer, where no such limit exists and a slow
 * connection would otherwise turn a slow answer into "not verified". The CLI calls
 * `useLocalTimeouts()` once at start-up; every request limit then becomes LOCAL_TIMEOUT_MS.
 * The ceiling is not "no limit" on purpose: a server that never answers must not hang a run forever.
 */
export const LOCAL_TIMEOUT_MS = 120_000;

let local = false;

export function useLocalTimeouts(on = true): void {
  local = on;
}

/** The limit to use for a request that the website would cap at `ms`. */
export function requestTimeoutMs(ms: number): number {
  return local ? Math.max(ms, LOCAL_TIMEOUT_MS) : ms;
}

export function timeoutSignal(ms: number): AbortSignal {
  return AbortSignal.timeout(requestTimeoutMs(ms));
}
