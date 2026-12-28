export interface DebouncedScheduler {
  schedule: (fn: () => void) => void;
  flush: () => void;
  cancel: () => void;
  hasPending: () => boolean;
}

/**
 * Coalesces rapid synchronous calls (e.g. draft auto-save to localStorage)
 * into a single delayed write while supporting immediate flush on close/unmount
 * and cancel on explicit clear/submit.
 */
export function createDebouncedScheduler(delayMs: number): DebouncedScheduler {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingFn: (() => void) | null = null;

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pendingFn = null;
  };

  const flush = () => {
    if (!pendingFn) {
      cancel();
      return;
    }
    const fn = pendingFn;
    cancel();
    fn();
  };

  const schedule = (fn: () => void) => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pendingFn = fn;
    timer = setTimeout(() => {
      const toRun = pendingFn;
      timer = null;
      pendingFn = null;
      if (toRun) toRun();
    }, delayMs);
  };

  const hasPending = () => pendingFn !== null;

  return { schedule, flush, cancel, hasPending };
}

export interface RequestGuardToken {
  reqId: number;
  signal: AbortSignal | undefined;
}

export interface LatestRequestGuard {
  next: () => RequestGuardToken;
  isCurrent: (reqId: number, signal?: AbortSignal) => boolean;
  abort: () => void;
}

/**
 * Combines AbortController cancellation with a monotonic request sequence ID
 * so stale/out-of-order async responses can never overwrite newer UI state.
 */
export function createLatestRequestGuard(): LatestRequestGuard {
  let latestReqId = 0;
  let controller: AbortController | null = null;

  const abort = () => {
    latestReqId += 1;
    if (controller) {
      controller.abort();
      controller = null;
    }
  };

  const next = (): RequestGuardToken => {
    if (controller) {
      controller.abort();
      controller = null;
    }
    latestReqId += 1;
    if (typeof AbortController !== 'undefined') {
      controller = new AbortController();
      return { reqId: latestReqId, signal: controller.signal };
    }
    return { reqId: latestReqId, signal: undefined };
  };

  const isCurrent = (reqId: number, signal?: AbortSignal): boolean => {
    if (reqId !== latestReqId) return false;
    if (signal && signal.aborted) return false;
    return true;
  };

  return { next, isCurrent, abort };
}

export interface ThrottleGate {
  shouldRun: (nowMs?: number) => boolean;
  reset: () => void;
}

/**
 * Simple minimum-interval throttle gate for noisy browser events
 * such as window focus and document visibilitychange.
 */
export function createThrottleGate(minIntervalMs: number): ThrottleGate {
  let lastRunMs = -Infinity;

  const shouldRun = (nowMs: number = Date.now()): boolean => {
    if (nowMs - lastRunMs < minIntervalMs) {
      return false;
    }
    lastRunMs = nowMs;
    return true;
  };

  const reset = () => {
    lastRunMs = -Infinity;
  };

  return { shouldRun, reset };
}
