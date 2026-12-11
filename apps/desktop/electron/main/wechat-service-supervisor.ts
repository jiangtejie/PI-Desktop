/**
 * Candidate/live generations for the WeChat data utility process.
 *
 * The supervisor is pure: it talks to a `utilityProcess`-shaped object
 * injected through `fork`, so the generation fence is testable without
 * Electron. The adapter (`wechat-service.ts`) owns the real process, the
 * service name, and the child environment.
 *
 * Invariants:
 * - exactly one live generation serves `call`; a verified candidate is never
 *   reachable from callers until `promoteCandidate`.
 * - promotion stops the previous generation and fails its pending calls with
 *   `WECHAT_RESTARTING`; a late reply from the old process cannot resolve a
 *   call in the new generation because pending entries are matched by process.
 * - a failed verification or cancellation stops the candidate and leaves the
 *   live generation untouched.
 */
export type ServiceProcess = {
  postMessage(message: unknown): void;
  on(event: "message" | "exit", handler: (value: unknown) => void): void;
  kill(): void;
  pid?: number;
};

export type WechatServiceState = "disconnected" | "connected" | "error";

export type WechatServiceStatus = {
  state: WechatServiceState;
  processId?: number;
};

type ServiceError = Error & { code: string; errorCode: string };

type Pending = {
  process: ServiceProcess;
  generation: number;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type ServiceResponse = {
  id: number;
  ok: boolean;
  data: unknown;
  code?: string;
  message?: string;
};

export const WECHAT_CONNECT_TIMEOUT_MS = 60_000;
export const WECHAT_CALL_TIMEOUT_MS = 60_000;
export const WECHAT_ACQUIRE_TIMEOUT_MS = 240_000;

function serviceError(code: string, message = code): ServiceError {
  return Object.assign(new Error(message), { code, errorCode: code });
}

function readResponse(value: unknown): ServiceResponse | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as {
    id?: unknown;
    ok?: unknown;
    data?: unknown;
    error?: { code?: unknown; message?: unknown } | null;
  };
  if (typeof candidate.id !== "number") return null;
  const error = candidate.error && typeof candidate.error === "object" ? candidate.error : null;
  return {
    id: candidate.id,
    ok: candidate.ok === true,
    data: candidate.data,
    code: typeof error?.code === "string" ? error.code : undefined,
    message: typeof error?.message === "string" ? error.message : undefined,
  };
}

export class WechatServiceSupervisor {
  private candidate: ServiceProcess | null = null;
  private live: ServiceProcess | null = null;
  private currentGeneration = 0;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly liveExitHandlers = new Set<() => void>();
  private readonly deps: {
    fork: (env: Record<string, string>) => ServiceProcess;
  };

  constructor(deps: { fork: (env: Record<string, string>) => ServiceProcess }) {
    this.deps = deps;
  }

  /**
   * The live generation, advanced by every promotion, disconnect, and live
   * service exit. Media tokens minted under an older generation stop
   * resolving, so replacing, ending, or losing the connection invalidates
   * every URL minted before it.
   */
  get generation(): number {
    return this.currentGeneration;
  }

  /**
   * Notifies when a live generation exits unexpectedly. A candidate exit and
   * a requested `disconnect` are not losses and never fire this hook, so a
   * listener can treat it as a crash signal and schedule recovery.
   */
  subscribeLiveExit(handler: () => void): () => void {
    this.liveExitHandlers.add(handler);
    return () => {
      this.liveExitHandlers.delete(handler);
    };
  }

  /**
   * Forks an isolated candidate and verifies it with `connection.connect`.
   *
   * Any previous candidate is canceled first. On success the candidate stays
   * alive until it is promoted or canceled; on failure it is stopped and the
   * live generation keeps serving.
   */
  async startCandidate(connect: unknown): Promise<unknown> {
    this.cancelCandidate();
    const service = this.deps.fork({});
    this.candidate = service;
    service.on("message", (message) => this.onMessage(service, message));
    service.on("exit", () => this.onExit(service));
    try {
      return await this.request(
        service,
        this.currentGeneration,
        "connection.connect",
        connect,
        WECHAT_CONNECT_TIMEOUT_MS,
      );
    } catch (error) {
      if (this.candidate === service) {
        this.candidate = null;
        this.rejectFor(service, "WECHAT_RESTARTING");
        service.kill();
      }
      throw error;
    }
  }

  /**
   * Makes the verified candidate the live generation.
   *
   * Pending calls issued against the previous generation fail with
   * `WECHAT_RESTARTING`, and the previous process is stopped.
   */
  promoteCandidate(): void {
    if (!this.candidate) throw new Error("no WeChat candidate service");
    const previous = this.live;
    const previousGeneration = this.currentGeneration;
    this.live = this.candidate;
    this.candidate = null;
    this.currentGeneration += 1;
    this.rejectWhere((entry) => entry.generation === previousGeneration, "WECHAT_RESTARTING");
    previous?.kill();
  }

  /** Stops the candidate only; the live generation is untouched. */
  cancelCandidate(): void {
    const candidate = this.candidate;
    if (!candidate) return;
    this.candidate = null;
    this.rejectFor(candidate, "WECHAT_RESTARTING");
    candidate.kill();
  }

  /** Stops every generation, rejects pending calls, and resets the state. */
  disconnect(): void {
    const live = this.live;
    const candidate = this.candidate;
    this.live = null;
    this.candidate = null;
    // A disconnect also ends the connection a media token was minted under,
    // so the fence advances here too; a mint racing this call fails closed.
    this.currentGeneration += 1;
    this.rejectAll("WECHAT_NOT_CONNECTED");
    live?.kill();
    if (candidate && candidate !== live) candidate.kill();
  }

  /**
   * Runs one method in an isolated, idle service process and stops it after
   * the answer. Used by `keys.acquire`: key discovery does not need or mutate
   * a stored connection, and a crash cannot affect the live generation.
   */
  callOneShot<T>(
    method: string,
    params?: unknown,
    timeoutMs = WECHAT_ACQUIRE_TIMEOUT_MS,
  ): Promise<T> {
    let service: ServiceProcess;
    try {
      service = this.deps.fork({});
    } catch (error) {
      return Promise.reject(error);
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error, value?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          service.kill();
        } catch {
          // The process may already be gone.
        }
        if (error) reject(error);
        else resolve(value as T);
      };
      const timer = setTimeout(
        () => finish(serviceError("WECHAT_TIMEOUT")),
        timeoutMs,
      );
      service.on("message", (message) => {
        const response = readResponse(message);
        if (!response || response.id !== id) return;
        if (response.ok) finish(undefined, response.data);
        else
          finish(
            serviceError(
              response.code ?? "WECHAT_SERVICE_FAILED",
              response.message,
            ),
          );
      });
      service.on("exit", () => finish(serviceError("WECHAT_NOT_CONNECTED")));
      try {
        service.postMessage({ id, method, params });
      } catch (cause) {
        const error = serviceError("WECHAT_RESTARTING");
        error.cause = cause;
        finish(error);
      }
    });
  }

  /** Sends a call to the live generation; `WECHAT_NOT_CONNECTED` otherwise. */
  call<T>(method: string, params?: unknown, timeoutMs = WECHAT_CALL_TIMEOUT_MS): Promise<T> {
    if (!this.live) return Promise.reject(serviceError("WECHAT_NOT_CONNECTED"));
    return this.request(this.live, this.currentGeneration, method, params, timeoutMs) as Promise<T>;
  }

  status(): WechatServiceStatus {
    if (this.live) {
      return typeof this.live.pid === "number"
        ? { state: "connected", processId: this.live.pid }
        : { state: "connected" };
    }
    return this.candidate ? { state: "error" } : { state: "disconnected" };
  }

  private request(
    service: ServiceProcess,
    generation: number,
    method: string,
    params: unknown,
    timeoutMs: number,
  ): Promise<unknown> {
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(serviceError("WECHAT_TIMEOUT"));
      }, timeoutMs);
      this.pending.set(id, { process: service, generation, resolve, reject, timer });
      try {
        service.postMessage({ id, method, params });
      } catch (cause) {
        this.pending.delete(id);
        clearTimeout(timer);
        const error = serviceError("WECHAT_RESTARTING");
        error.cause = cause;
        reject(error);
      }
    });
  }

  private onMessage(service: ServiceProcess, message: unknown): void {
    const response = readResponse(message);
    if (!response) return;
    const entry = this.pending.get(response.id);
    // A reply from a stopped or replaced generation never resolves anything.
    if (!entry || entry.process !== service) return;
    this.pending.delete(response.id);
    clearTimeout(entry.timer);
    if (response.ok) {
      entry.resolve(response.data);
      return;
    }
    entry.reject(serviceError(response.code ?? "WECHAT_SERVICE_FAILED", response.message));
  }

  private onExit(service: ServiceProcess): void {
    if (this.candidate === service) this.candidate = null;
    const lostLive = this.live === service;
    if (lostLive) {
      this.live = null;
      // A crashed live process ends the connection its media tokens were
      // minted under. Advance the fence so those URLs stop resolving now
      // instead of lingering until their expiry.
      this.currentGeneration += 1;
    }
    this.rejectFor(service, "WECHAT_RESTARTING");
    if (!lostLive) return;
    for (const handler of [...this.liveExitHandlers]) {
      try {
        handler();
      } catch (error) {
        console.error("WeChat live-exit handler failed", error);
      }
    }
  }

  private rejectFor(service: ServiceProcess, code: string): void {
    this.rejectWhere((entry) => entry.process === service, code);
  }

  private rejectWhere(predicate: (entry: Pending) => boolean, code: string): void {
    for (const [id, entry] of this.pending) {
      if (!predicate(entry)) continue;
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(serviceError(code));
    }
  }

  private rejectAll(code: string): void {
    this.rejectWhere(() => true, code);
  }
}
