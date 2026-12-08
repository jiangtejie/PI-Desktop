import { randomUUID } from "node:crypto";
import { ErrorCodes, IPC } from "@pi-desktop/shared";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import {
  createPinSecret,
  operatorError,
  WECHAT_MAX_PIN_LENGTH,
  type WechatOperatorHost,
  type WechatOperatorSessionManager,
  type WechatShiftEndReason,
} from "../wechat-operator-session";
import type { IpcRegistrar } from "./types";

/**
 * Renderer-facing operator and shift channels (Phase A identity).
 *
 * Main owns every identity decision; these channels are the trust boundary:
 *
 * - Every channel is pinned to the trusted main window.
 * - Renderer fields outside each channel's allowlist are rejected before the
 *   session or the host is touched, so no channel is a generic host proxy.
 * - Admin channels (`create`, `update`, `adminUnlock`) re-check the role and
 *   the unlocked-admin window through the session manager on entry; the
 *   renderer's own view of `adminUnlocked` is presentation only.
 * - PINs are bounded, hashed here with a fresh salt, and dropped. Neither the
 *   plaintext nor the hash ever reaches a log, an audit row, or a renderer
 *   answer.
 * - An administrator row always keeps a stored PIN hash: `create` requires a
 *   PIN for the admin role and `update` requires one when it promotes a
 *   PIN-less operator (a target that already has one keeps its hash). The
 *   host refuses the admin-without-hash state on every path.
 * - The audit read forces an operator's own filter; only an unlocked admin
 *   may name another operator or read the unfiltered ledger.
 */

const VERIFY_FIELDS = ["operatorId", "pin"] as const;
const TOUCH_FIELDS = [] as const;
const LOCK_FIELDS = ["reason"] as const;
const CREATE_FIELDS = ["name", "role", "pin"] as const;
const UPDATE_FIELDS = ["id", "name", "role", "disabled", "pin"] as const;
const ADMIN_UNLOCK_FIELDS = ["pin"] as const;
const AUDIT_LIST_FIELDS = ["operatorId", "limit"] as const;

const MAX_OPERATOR_ID_LENGTH = 64;
const MAX_OPERATOR_NAME_LENGTH = 80;
const MIN_PIN_LENGTH = 4;
const MAX_AUDIT_LIMIT = 500;
const MIN_AUDIT_LIMIT = 1;
/** The host's own shift end reasons; anything else is a renderer bug. */
const SHIFT_END_REASONS = ["switch", "idle", "quit"] as const;

export type WechatOperatorsIpcOptions = {
  registrar: IpcRegistrar;
  getMainWindow: () => BrowserWindow | null;
  getHost: () => WechatOperatorHost | null;
  session: WechatOperatorSessionManager;
};

function authRequired(message: string): Error {
  return Object.assign(new Error(message), {
    errorCode: "WECHAT_AUTH_REQUIRED",
    code: "WECHAT_AUTH_REQUIRED",
  });
}

function invalidParams(message: string): Error {
  return Object.assign(new Error(message), {
    errorCode: ErrorCodes.INVALID_PARAMS,
    code: ErrorCodes.INVALID_PARAMS,
  });
}

/** Keeps only the channel's declared fields; anything else is a renderer bug. */
function readFields(params: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (params === undefined || params === null) return {};
  if (typeof params !== "object" || Array.isArray(params)) {
    throw invalidParams("params must be an object");
  }
  const fields = params as Record<string, unknown>;
  for (const field of Object.keys(fields)) {
    if (!allowed.includes(field)) throw invalidParams(`unsupported parameter: ${field}`);
  }
  return fields;
}

function requireText(fields: Record<string, unknown>, field: string): string {
  const value = fields[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw invalidParams(`${field} required`);
  }
  return value.trim();
}

function requireBoundedId(fields: Record<string, unknown>, field: string): string {
  const id = requireText(fields, field);
  if (id.length > MAX_OPERATOR_ID_LENGTH) throw invalidParams(`${field} out of bounds`);
  return id;
}

/** A PIN is optional on selection; when present it is a bounded string. */
function readOptionalPin(fields: Record<string, unknown>): string | undefined {
  const value = fields.pin;
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw invalidParams("pin must be a string");
  if (value.length > WECHAT_MAX_PIN_LENGTH) throw invalidParams("pin out of bounds");
  return value;
}

/** Admin unlock always submits a PIN; an empty one is a renderer bug. */
function readRequiredPin(fields: Record<string, unknown>): string {
  const pin = readOptionalPin(fields);
  if (pin === undefined) throw invalidParams("pin required");
  return pin;
}

function readOperatorRole(value: unknown): "admin" | "operator" {
  if (value === "admin" || value === "operator") return value;
  throw invalidParams("role must be admin or operator");
}

export function registerWechatOperatorsIpc(options: WechatOperatorsIpcOptions): void {
  const { registrar, getMainWindow, getHost, session } = options;

  const assertSender = (event: IpcMainInvokeEvent): void => {
    registrar.assertMainWindowSender(event);
    const window = getMainWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents) {
      throw Object.assign(new Error("renderer is not the main window"), {
        errorCode: "PERMISSION_DENIED",
      });
    }
  };

  const requireHost = (): WechatOperatorHost => {
    const host = getHost();
    if (!host) throw operatorError("WECHAT_RESTARTING", "host unavailable");
    return host;
  };

  registrar.handleWithEvent(IPC.invoke.wechatOperatorsList, async (event, params) => {
    assertSender(event);
    readFields(params, []);
    return session.list();
  });

  registrar.handleWithEvent(IPC.invoke.wechatOperatorsVerify, async (event, params) => {
    assertSender(event);
    const fields = readFields(params, VERIFY_FIELDS);
    const operatorId = requireBoundedId(fields, "operatorId");
    const pin = readOptionalPin(fields);
    return session.verify(operatorId, pin);
  });

  registrar.handleWithEvent(IPC.invoke.wechatOperatorsTouch, async (event, params) => {
    assertSender(event);
    readFields(params, TOUCH_FIELDS);
    return session.touch();
  });

  registrar.handleWithEvent(IPC.invoke.wechatOperatorsLock, async (event, params) => {
    assertSender(event);
    const fields = readFields(params, LOCK_FIELDS);
    let reason: WechatShiftEndReason = "switch";
    if (fields.reason !== undefined) {
      const requested = fields.reason;
      if (typeof requested !== "string" || !(SHIFT_END_REASONS as readonly string[]).includes(requested)) {
        throw invalidParams("reason must be switch, idle or quit");
      }
      reason = requested as WechatShiftEndReason;
    }
    await session.lock(reason);
    return session.snapshot();
  });

  registrar.handleWithEvent(IPC.invoke.wechatOperatorsCreate, async (event, params) => {
    assertSender(event);
    const fields = readFields(params, CREATE_FIELDS);
    // Role and admin window first: a locked or non-admin session must not be
    // able to learn anything about the request path, and nothing below runs.
    //
    // Bootstrap exception: the very first administrator is created while no
    // shift exists yet (the setup gate). It is allowed only when the host
    // directory is empty; any later create still needs an unlocked admin.
    const snapshot = session.snapshot();
    let actingId: string | null = null;
    if (snapshot) {
      actingId = (await session.requireAdmin()).operatorId;
    } else {
      const directory = await requireHost().call<{ operators?: unknown[] }>(
        "wechat.operators.list",
        {},
      );
      const rows = Array.isArray(directory?.operators) ? directory.operators : [];
      if (rows.length > 0) {
        throw authRequired("administrator sign-in required");
      }
    }
    const name = requireText(fields, "name");
    if (name.length > MAX_OPERATOR_NAME_LENGTH) throw invalidParams("name out of bounds");
    const role = readOperatorRole(fields.role);
    // The bootstrap row must be the administrator; creating only an operator
    // first would leave the workstation with no way to sign in as admin.
    if (snapshot === null && role !== "admin") {
      throw invalidParams("the first operator must be an administrator");
    }
    // Administrators always carry a PIN — without one, admin actions could
    // never be unlocked. Operators may sign in without one.
    const pin = readOptionalPin(fields);
    if (role === "admin" && pin === undefined) {
      throw invalidParams("administrators need a PIN of at least 4 characters");
    }
    if (pin !== undefined && pin.length < MIN_PIN_LENGTH) {
      throw invalidParams("pin must be at least 4 characters");
    }
    const secret = pin === undefined ? { pinHash: "", pinSalt: "" } : createPinSecret(pin);
    const host = requireHost();
    const result = await host.call<{ operator?: unknown }>("wechat.operators.create", {
      id: randomUUID(),
      name,
      role,
      pinHash: secret.pinHash,
      pinSalt: secret.pinSalt,
    });
    await session.audit({
      kind: "operator",
      operatorId: actingId ?? undefined,
      status: "ok",
      reasonCode: "create",
    });
    return result;
  });

  registrar.handleWithEvent(IPC.invoke.wechatOperatorsUpdate, async (event, params) => {
    assertSender(event);
    const fields = readFields(params, UPDATE_FIELDS);
    const acting = await session.requireAdmin();
    const id = requireBoundedId(fields, "id");
    const pin = readOptionalPin(fields);
    const updates: Record<string, unknown> = { id };
    if (fields.name !== undefined) {
      const name = requireText(fields, "name");
      if (name.length > MAX_OPERATOR_NAME_LENGTH) throw invalidParams("name out of bounds");
      updates.name = name;
    }
    if (fields.role !== undefined) updates.role = readOperatorRole(fields.role);
    if (fields.disabled !== undefined) {
      if (typeof fields.disabled !== "boolean") throw invalidParams("disabled must be a boolean");
      updates.disabled = fields.disabled;
    }
    if (Object.keys(updates).length === 1) {
      throw invalidParams("one of name, role or disabled is required");
    }
    // An administrator row always ends with a stored PIN hash. Granting the
    // role to a PIN-less operator therefore needs a PIN, hashed here with a
    // fresh salt; a target that already has one keeps the stored hash, so any
    // PIN sent instead of a promotion is a renderer contract violation rather
    // than a silent PIN reset.
    if (updates.role === "admin") {
      const directory = await session.list();
      const target = directory.operators.find((row) => row.id === id);
      if (target === undefined) {
        if (pin !== undefined) throw invalidParams("unknown operator");
      } else if (target.hasPin) {
        if (pin !== undefined) {
          throw invalidParams("pin is only accepted when promoting an operator without one");
        }
      } else {
        if (pin === undefined) {
          throw invalidParams("promoting a PIN-less operator needs a PIN of at least 4 characters");
        }
        if (pin.length < MIN_PIN_LENGTH) throw invalidParams("pin must be at least 4 characters");
        const secret = createPinSecret(pin);
        updates.pinHash = secret.pinHash;
        updates.pinSalt = secret.pinSalt;
      }
    } else if (pin !== undefined) {
      throw invalidParams("pin is only accepted when granting the admin role");
    }
    const host = requireHost();
    const result = await host.call<{ operator?: unknown }>("wechat.operators.update", updates);
    await session.audit({ kind: "operator", operatorId: acting.operatorId, status: "ok", reasonCode: "update" });
    return result;
  });

  registrar.handleWithEvent(IPC.invoke.wechatOperatorsAdminUnlock, async (event, params) => {
    assertSender(event);
    const fields = readFields(params, ADMIN_UNLOCK_FIELDS);
    const pin = readRequiredPin(fields);
    return session.adminUnlock(pin);
  });

  registrar.handleWithEvent(IPC.invoke.wechatAuditList, async (event, params) => {
    assertSender(event);
    const fields = readFields(params, AUDIT_LIST_FIELDS);
    const acting = await session.requireSession();
    let scopedOperatorId: string | undefined;
    if (acting.role === "admin") {
      if (fields.operatorId !== undefined) {
        const operatorId = requireText(fields, "operatorId");
        if (operatorId.length > 200) throw invalidParams("operatorId out of bounds");
        scopedOperatorId = operatorId;
      }
      // Reading another operator's ledger, or the whole one, is an admin
      // capability rather than a role label: the five-minute window must be
      // open. The admin's own rows stay readable like any operator's.
      if (scopedOperatorId !== acting.operatorId) {
        await session.requireAdmin();
      }
    } else {
      // The renderer never selects whose ledger an operator can read.
      scopedOperatorId = acting.operatorId;
    }
    const query: Record<string, unknown> = {};
    if (scopedOperatorId !== undefined) query.operatorId = scopedOperatorId;
    if (fields.limit !== undefined) {
      const limit = fields.limit;
      if (typeof limit !== "number" || !Number.isFinite(limit)) {
        throw invalidParams("limit must be a number");
      }
      query.limit = Math.min(MAX_AUDIT_LIMIT, Math.max(MIN_AUDIT_LIMIT, Math.floor(limit)));
    }
    const host = requireHost();
    return host.call("wechat.audit.list", query);
  });
}
