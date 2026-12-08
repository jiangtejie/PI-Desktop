//! Team identity RPC family (`wechat.operators.*`, `wechat.shift.*`, and
//! `wechat.audit.*`), schema v38.
//!
//! Host-core owns the operator directory, the shift log, and the audit
//! ledger; Main is the only client. PIN hash material leaves the host
//! exclusively through `wechat.operators.secret` (the trusted Main-only
//! boundary where scrypt verification happens); every other answer uses the
//! sanitized operator summary, so no list or update response can carry the
//! hash or salt. A missing and a disabled operator share one stable
//! `WECHAT_AUTH_FAILED` error so selection cannot probe the directory.

use serde_json::{json, Value};

use super::{rpc_err, AppState, JsonRpcError};
use crate::db::OperatorRecord;

const ROLES: [&str; 2] = ["admin", "operator"];
/// Shift end reasons the product defines: switching operators, the idle lock,
/// and quitting the app.
const SHIFT_END_REASONS: [&str; 3] = ["switch", "idle", "quit"];

const MAX_ID_LEN: usize = 64;
const MAX_NAME_CHARS: usize = 80;
/// scrypt output and salt are hex/base64 text far below this bound; anything
/// larger is not a hash this build produced.
const MAX_SECRET_LEN: usize = 256;
const MAX_KIND_LEN: usize = 64;
const MAX_STATUS_CHARS: usize = 32;
const MAX_REASON_CHARS: usize = 64;
const MAX_REF_LEN: usize = 200;
const MAX_PAYLOAD_BYTES: usize = 16 * 1024;
const DEFAULT_AUDIT_LIMIT: i64 = 100;
const MAX_AUDIT_LIMIT: i64 = 500;

fn invalid(message: impl Into<String>) -> JsonRpcError {
    rpc_err(1002, message, "INVALID_PARAMS")
}

fn internal(error: anyhow::Error) -> JsonRpcError {
    rpc_err(1000, error.to_string(), "INTERNAL")
}

/// One stable answer for "no PIN material available": a disabled operator and
/// an unknown id must be indistinguishable to the caller.
fn auth_failed() -> JsonRpcError {
    rpc_err(1001, "wechat auth failed", "WECHAT_AUTH_FAILED")
}

fn required_str<'a>(params: &'a Value, field: &str) -> Result<&'a str, JsonRpcError> {
    params
        .get(field)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| invalid(format!("{field} required")))
}

fn optional_bool(params: &Value, field: &str) -> Result<Option<bool>, JsonRpcError> {
    match params.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(value)) => Ok(Some(*value)),
        Some(_) => Err(invalid(format!("{field} must be a boolean"))),
    }
}

fn optional_i64(params: &Value, field: &str) -> Result<Option<i64>, JsonRpcError> {
    match params.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_i64()
            .map(Some)
            .ok_or_else(|| invalid(format!("{field} must be a number"))),
    }
}

fn optional_text<'a>(params: &'a Value, field: &str) -> Result<Option<&'a str>, JsonRpcError> {
    match params.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.as_str())),
        Some(_) => Err(invalid(format!("{field} must be a string"))),
    }
}

fn optional_enum<'a>(
    params: &'a Value,
    field: &str,
    allowed: &[&str],
) -> Result<Option<&'a str>, JsonRpcError> {
    match params.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) if allowed.contains(&value.as_str()) => Ok(Some(value.as_str())),
        Some(_) => Err(invalid(format!("{field} has an unsupported value"))),
    }
}

/// Optional id-like reference (operator, conversation, message, decision):
/// trimmed, non-empty, and length-bounded when present.
fn optional_ref<'a>(params: &'a Value, field: &str) -> Result<Option<&'a str>, JsonRpcError> {
    match optional_text(params, field)? {
        None => Ok(None),
        Some(value) => {
            let trimmed = value.trim();
            if trimmed.is_empty() || trimmed.len() > MAX_REF_LEN {
                return Err(invalid(format!("{field} out of bounds")));
            }
            Ok(Some(trimmed))
        }
    }
}

/// Explicit epoch-millisecond timestamps: shift boundaries and audit rows are
/// written by Main, which records the same instant it acted on.
fn required_at(params: &Value) -> Result<i64, JsonRpcError> {
    let at = optional_i64(params, "at")?.ok_or_else(|| invalid("at required"))?;
    if at < 0 {
        return Err(invalid("at must be an epoch timestamp"));
    }
    Ok(at)
}

fn parse_limit(params: &Value) -> Result<i64, JsonRpcError> {
    match params.get("limit") {
        None | Some(Value::Null) => Ok(DEFAULT_AUDIT_LIMIT),
        Some(value) => value
            .as_i64()
            .map(|limit| limit.clamp(1, MAX_AUDIT_LIMIT))
            .ok_or_else(|| invalid("limit must be a number")),
    }
}

/// Audit payload stays a bounded JSON document; an omitted payload is `{}`.
fn parse_payload(params: &Value) -> Result<String, JsonRpcError> {
    match params.get("payload") {
        None | Some(Value::Null) => Ok("{}".into()),
        Some(value) => {
            let payload =
                serde_json::to_string(value).map_err(|_| invalid("payload is not valid JSON"))?;
            if payload.len() > MAX_PAYLOAD_BYTES {
                return Err(invalid("payload out of bounds"));
            }
            Ok(payload)
        }
    }
}

fn validate_operator_fields(
    id: &str,
    name: &str,
    role: &str,
    pin_hash: &str,
    pin_salt: &str,
) -> Result<(), JsonRpcError> {
    if id.len() > MAX_ID_LEN {
        return Err(invalid("operator id out of bounds"));
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(invalid("operator name out of bounds"));
    }
    if !ROLES.contains(&role) {
        return Err(invalid("unknown operator role"));
    }
    if pin_hash.len() > MAX_SECRET_LEN || pin_salt.len() > MAX_SECRET_LEN {
        return Err(invalid("operator secret out of bounds"));
    }
    Ok(())
}

/// The wire shape for every operator answer except `secret`. Hash and salt are
/// absent by construction; `hasPin` tells Main whether a PIN is configured.
fn operator_row(record: &OperatorRecord) -> Value {
    json!({
        "id": record.id,
        "name": record.name,
        "role": record.role,
        "disabled": record.disabled,
        "hasPin": !record.pin_hash.is_empty(),
    })
}

pub fn handle(st: &AppState, method: &str, params: Value) -> Result<Value, JsonRpcError> {
    match method {
        "wechat.operators.list" => {
            let operators = st.db.wechat_operator_list().map_err(internal)?;
            let rows: Vec<Value> = operators.iter().map(operator_row).collect();
            Ok(json!({ "operators": rows }))
        }
        "wechat.operators.create" => {
            let id = required_str(&params, "id")?;
            let name = required_str(&params, "name")?;
            let role = required_str(&params, "role")?;
            // A PIN is optional at the directory level: the console requires
            // one for administrators but lets operators sign in without one.
            // The pair is stored together or not at all, so a half-written
            // secret is refused instead of leaving an unusable login.
            let pin_hash = optional_text(&params, "pinHash")?
                .unwrap_or_default()
                .trim()
                .to_string();
            let pin_salt = optional_text(&params, "pinSalt")?
                .unwrap_or_default()
                .trim()
                .to_string();
            if pin_hash.is_empty() != pin_salt.is_empty() {
                return Err(invalid("pinHash and pinSalt must be set together"));
            }
            if role == "admin" && pin_hash.is_empty() {
                return Err(invalid("administrators need a PIN hash"));
            }
            validate_operator_fields(id, name, role, &pin_hash, &pin_salt)?;
            let operator = st
                .db
                .wechat_operator_create(id, name, role, &pin_hash, &pin_salt)
                .map_err(internal)?;
            Ok(json!({ "operator": operator_row(&operator) }))
        }
        "wechat.operators.update" => {
            let id = required_str(&params, "id")?;
            if id.len() > MAX_ID_LEN {
                return Err(invalid("operator id out of bounds"));
            }
            let name = match optional_text(&params, "name")? {
                None => None,
                Some(value) => {
                    let trimmed = value.trim();
                    if trimmed.is_empty() || trimmed.chars().count() > MAX_NAME_CHARS {
                        return Err(invalid("operator name out of bounds"));
                    }
                    Some(trimmed)
                }
            };
            let role = optional_enum(&params, "role", &ROLES)?;
            let disabled = optional_bool(&params, "disabled")?;
            // PIN material is replaced as a pair; an absent pair keeps the
            // stored hash and salt. Main only sends a pair when it promotes a
            // PIN-less operator, so a one-sided pair is a caller bug.
            let pin_hash = optional_text(&params, "pinHash")?
                .unwrap_or_default()
                .trim()
                .to_string();
            let pin_salt = optional_text(&params, "pinSalt")?
                .unwrap_or_default()
                .trim()
                .to_string();
            if pin_hash.is_empty() != pin_salt.is_empty() {
                return Err(invalid("pinHash and pinSalt must be set together"));
            }
            if pin_hash.len() > MAX_SECRET_LEN || pin_salt.len() > MAX_SECRET_LEN {
                return Err(invalid("operator secret out of bounds"));
            }
            // Decide the admin-has-PIN invariant here so a violation is the
            // stable INVALID_PARAMS answer; the store repeats the check as the
            // final guard inside the write transaction.
            let current = st
                .db
                .wechat_operator_get(id)
                .map_err(internal)?
                .ok_or_else(|| internal(anyhow::anyhow!("operator {id} not found")))?;
            let next_role = role.unwrap_or(current.role.as_str());
            let keeps_hash = !pin_hash.is_empty() || !current.pin_hash.trim().is_empty();
            if next_role == "admin" && !keeps_hash {
                return Err(invalid("administrators need a PIN hash"));
            }
            let secret = if pin_hash.is_empty() {
                None
            } else {
                Some((pin_hash.as_str(), pin_salt.as_str()))
            };
            let operator = st
                .db
                .wechat_operator_update(id, name, role, disabled, secret)
                .map_err(internal)?;
            Ok(json!({ "operator": operator_row(&operator) }))
        }
        "wechat.operators.secret" => {
            let id = required_str(&params, "id")?;
            match st.db.wechat_operator_secret(id).map_err(internal)? {
                Some((pin_hash, pin_salt)) => Ok(json!({
                    "pinHash": pin_hash,
                    "pinSalt": pin_salt,
                })),
                None => Err(auth_failed()),
            }
        }
        "wechat.shift.start" => {
            let operator_id = required_str(&params, "operatorId")?;
            if operator_id.len() > MAX_ID_LEN {
                return Err(invalid("operator id out of bounds"));
            }
            let at = required_at(&params)?;
            let shift = st.db.wechat_shift_open(operator_id, at).map_err(internal)?;
            Ok(json!({ "shift": shift }))
        }
        "wechat.shift.end" => {
            let at = required_at(&params)?;
            let reason = required_str(&params, "reason")?;
            if !SHIFT_END_REASONS.contains(&reason) {
                return Err(invalid("unknown shift end reason"));
            }
            let shift = st.db.wechat_shift_close(at, reason).map_err(internal)?;
            Ok(json!({ "shift": shift }))
        }
        "wechat.shift.current" => {
            let shift = st.db.wechat_shift_current().map_err(internal)?;
            Ok(json!({ "shift": shift }))
        }
        "wechat.audit.append" => {
            let kind = required_str(&params, "kind")?;
            if kind.chars().count() > MAX_KIND_LEN {
                return Err(invalid("audit kind out of bounds"));
            }
            let status = required_str(&params, "status")?;
            if status.chars().count() > MAX_STATUS_CHARS {
                return Err(invalid("audit status out of bounds"));
            }
            let reason_code = match optional_text(&params, "reasonCode")? {
                None => None,
                Some(value) => {
                    let trimmed = value.trim();
                    if trimmed.is_empty() || trimmed.chars().count() > MAX_REASON_CHARS {
                        return Err(invalid("reason code out of bounds"));
                    }
                    Some(trimmed)
                }
            };
            let operator_id = optional_ref(&params, "operatorId")?;
            let conversation_id = optional_ref(&params, "conversationId")?;
            let message_id = optional_ref(&params, "messageId")?;
            let decision_id = optional_ref(&params, "decisionId")?;
            let payload = parse_payload(&params)?;
            let at = required_at(&params)?;
            let id = st
                .db
                .wechat_audit_append(
                    kind,
                    operator_id,
                    conversation_id,
                    message_id,
                    decision_id,
                    status,
                    reason_code,
                    &payload,
                    at,
                )
                .map_err(internal)?;
            Ok(json!({ "id": id }))
        }
        "wechat.audit.list" => {
            let operator_filter = optional_ref(&params, "operatorId")?;
            let limit = parse_limit(&params)?;
            let rows = st
                .db
                .wechat_audit_list(operator_filter, limit)
                .map_err(internal)?;
            Ok(json!({ "rows": rows }))
        }
        _ => Err(rpc_err(
            1004,
            "unknown wechat team method",
            "METHOD_NOT_FOUND",
        )),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use tokio::sync::{mpsc, Mutex};

    use super::*;
    use crate::rpc::handle_request;

    fn test_state() -> (tempfile::TempDir, AppState) {
        let dir = tempfile::tempdir().unwrap();
        let st = AppState::open(dir.path()).unwrap();
        (dir, st)
    }

    fn create_params(id: &str, name: &str, role: &str) -> Value {
        json!({ "id": id, "name": name, "role": role, "pinHash": "aa", "pinSalt": "bb" })
    }

    #[test]
    fn operators_are_listed_without_secrets() {
        let (_dir, st) = test_state();
        handle(
            &st,
            "wechat.operators.create",
            json!({
                "id": "op1", "name": "Li", "role": "admin", "pinHash": "aa", "pinSalt": "bb"
            }),
        )
        .unwrap();
        let listed = handle(&st, "wechat.operators.list", json!({})).unwrap();
        let row = &listed["operators"][0];
        assert_eq!(row["name"], "Li");
        assert_eq!(row["hasPin"], true);
        assert!(row.get("pinHash").is_none() && row.get("pinSalt").is_none());
    }

    #[test]
    fn a_pin_less_operator_is_created_and_lists_without_a_pin() {
        let (_dir, st) = test_state();
        let created = handle(
            &st,
            "wechat.operators.create",
            json!({ "id": "op1", "name": "Zhao", "role": "operator" }),
        )
        .unwrap();
        assert_eq!(created["operator"]["hasPin"], false);
        assert!(created["operator"].get("pinHash").is_none());
        assert!(created["operator"].get("pinSalt").is_none());

        let listed = handle(&st, "wechat.operators.list", json!({})).unwrap();
        assert_eq!(listed["operators"][0]["hasPin"], false);

        // The secret of a PIN-less operator is the empty pair; Main skips the
        // comparison entirely through `hasPin` and never treats it as a match.
        let secret = handle(&st, "wechat.operators.secret", json!({ "id": "op1" })).unwrap();
        assert_eq!(secret["pinHash"], "");
        assert_eq!(secret["pinSalt"], "");

        // A half-written secret pair is still refused.
        let half = handle(
            &st,
            "wechat.operators.create",
            json!({ "id": "op2", "name": "Li", "role": "admin", "pinHash": "aa" }),
        )
        .expect_err("half a secret");
        assert_eq!(half.code, 1002);
        assert_eq!(half.data, Some(json!({ "errorCode": "INVALID_PARAMS" })));
    }

    #[test]
    fn secrets_come_from_the_secret_method_only() {
        let (_dir, st) = test_state();
        handle(
            &st,
            "wechat.operators.create",
            json!({
                "id": "op1", "name": "Li", "role": "admin", "pinHash": "aa", "pinSalt": "bb"
            }),
        )
        .unwrap();
        let secret = handle(&st, "wechat.operators.secret", json!({ "id": "op1" })).unwrap();
        assert_eq!(secret["pinHash"], "aa");
        assert_eq!(secret["pinSalt"], "bb");
        let unknown = handle(&st, "wechat.operators.secret", json!({ "id": "missing" }));
        assert!(unknown.is_err());
    }

    #[test]
    fn shift_and_audit_methods_round_trip() {
        let (_dir, st) = test_state();
        handle(
            &st,
            "wechat.operators.create",
            json!({
                "id": "op1", "name": "Li", "role": "admin", "pinHash": "aa", "pinSalt": "bb"
            }),
        )
        .unwrap();
        handle(
            &st,
            "wechat.shift.start",
            json!({ "operatorId": "op1", "at": 100 }),
        )
        .unwrap();
        assert_eq!(
            handle(&st, "wechat.shift.current", json!({})).unwrap()["shift"]["operatorId"],
            "op1"
        );
        let id = handle(
            &st,
            "wechat.audit.append",
            json!({
                "kind": "shift", "operatorId": "op1", "status": "ok", "at": 100
            }),
        )
        .unwrap()["id"]
            .as_i64()
            .unwrap();
        let rows = handle(
            &st,
            "wechat.audit.list",
            json!({ "operatorId": "op1", "limit": 10 }),
        )
        .unwrap();
        assert_eq!(rows["rows"][0]["id"].as_i64(), Some(id));
    }

    #[test]
    fn a_missing_or_disabled_operator_secret_is_the_same_stable_error() {
        let (_dir, st) = test_state();
        handle(
            &st,
            "wechat.operators.create",
            create_params("op1", "Li", "admin"),
        )
        .unwrap();
        handle(
            &st,
            "wechat.operators.create",
            create_params("op2", "Zhao", "operator"),
        )
        .unwrap();
        handle(
            &st,
            "wechat.operators.update",
            json!({ "id": "op2", "disabled": true }),
        )
        .unwrap();

        let missing = handle(&st, "wechat.operators.secret", json!({ "id": "ghost" }))
            .expect_err("missing operator");
        let disabled = handle(&st, "wechat.operators.secret", json!({ "id": "op2" }))
            .expect_err("disabled operator");
        assert_eq!(missing.code, disabled.code);
        assert_eq!(missing.message, disabled.message);
        assert_eq!(
            missing.data,
            Some(json!({ "errorCode": "WECHAT_AUTH_FAILED" }))
        );
        assert_eq!(disabled.data, missing.data);
    }

    #[test]
    fn promoting_a_pin_less_operator_to_admin_requires_a_hash() {
        let (_dir, st) = test_state();
        handle(
            &st,
            "wechat.operators.create",
            create_params("op1", "Li", "admin"),
        )
        .unwrap();
        handle(
            &st,
            "wechat.operators.create",
            json!({ "id": "op2", "name": "Zhao", "role": "operator" }),
        )
        .unwrap();

        // A direct RPC update may not grant admin without stored hash
        // material: no Main path can satisfy the invariant otherwise.
        let refused = handle(
            &st,
            "wechat.operators.update",
            json!({ "id": "op2", "role": "admin" }),
        )
        .expect_err("admin without a hash");
        assert_eq!(refused.code, 1002);
        assert_eq!(refused.data, Some(json!({ "errorCode": "INVALID_PARAMS" })));
        let listed = handle(&st, "wechat.operators.list", json!({})).unwrap();
        assert_eq!(
            listed["operators"][1]["role"], "operator",
            "a refused promotion writes nothing"
        );

        // A one-sided secret pair is still invalid.
        let half = handle(
            &st,
            "wechat.operators.update",
            json!({ "id": "op2", "role": "admin", "pinHash": "cc" }),
        )
        .expect_err("half a secret");
        assert_eq!(half.code, 1002);

        // With a hash pair the promotion succeeds and the secret is stored.
        let promoted = handle(
            &st,
            "wechat.operators.update",
            json!({ "id": "op2", "role": "admin", "pinHash": "cc", "pinSalt": "dd" }),
        )
        .unwrap();
        assert_eq!(promoted["operator"]["role"], "admin");
        assert_eq!(promoted["operator"]["hasPin"], true);
        assert!(promoted["operator"].get("pinHash").is_none());
        let secret = handle(&st, "wechat.operators.secret", json!({ "id": "op2" })).unwrap();
        assert_eq!(secret["pinHash"], "cc");
        assert_eq!(secret["pinSalt"], "dd");

        // Renaming an administrator keeps the stored hash untouched.
        handle(
            &st,
            "wechat.operators.update",
            json!({ "id": "op2", "name": "Zhao Wei" }),
        )
        .unwrap();
        let kept = handle(&st, "wechat.operators.secret", json!({ "id": "op2" })).unwrap();
        assert_eq!(kept["pinHash"], "cc");

        // Demoting needs no hash and is unaffected by the invariant.
        let demoted = handle(
            &st,
            "wechat.operators.update",
            json!({ "id": "op2", "role": "operator" }),
        )
        .unwrap();
        assert_eq!(demoted["operator"]["role"], "operator");
        assert_eq!(demoted["operator"]["hasPin"], true);
    }

    #[test]
    fn updates_are_sanitized_and_the_last_admin_is_protected() {
        let (_dir, st) = test_state();
        handle(
            &st,
            "wechat.operators.create",
            create_params("op1", "Li", "admin"),
        )
        .unwrap();
        let refused = handle(
            &st,
            "wechat.operators.update",
            json!({ "id": "op1", "role": "operator" }),
        );
        assert!(refused.is_err(), "the last enabled admin must survive");

        handle(
            &st,
            "wechat.operators.create",
            create_params("op2", "Zhao", "admin"),
        )
        .unwrap();
        let demoted = handle(
            &st,
            "wechat.operators.update",
            json!({ "id": "op1", "name": "Li Wei", "role": "operator" }),
        )
        .unwrap();
        assert_eq!(demoted["operator"]["role"], "operator");
        assert_eq!(demoted["operator"]["name"], "Li Wei");
        assert_eq!(demoted["operator"]["hasPin"], true);
        assert!(demoted["operator"].get("pinHash").is_none());
        assert!(demoted["operator"].get("pinSalt").is_none());

        // Disabling a non-admin is fine and keeps the row listed.
        handle(
            &st,
            "wechat.operators.create",
            create_params("op3", "Wang", "operator"),
        )
        .unwrap();
        let disabled = handle(
            &st,
            "wechat.operators.update",
            json!({ "id": "op3", "disabled": true }),
        )
        .unwrap();
        assert_eq!(disabled["operator"]["disabled"], true);
        let listed = handle(&st, "wechat.operators.list", json!({})).unwrap();
        assert_eq!(listed["operators"].as_array().unwrap().len(), 3);
    }

    #[test]
    fn shift_end_reports_the_closed_shift_or_null() {
        let (_dir, st) = test_state();
        handle(
            &st,
            "wechat.operators.create",
            create_params("op1", "Li", "admin"),
        )
        .unwrap();
        let nothing = handle(
            &st,
            "wechat.shift.end",
            json!({ "at": 50, "reason": "quit" }),
        )
        .unwrap();
        assert_eq!(nothing, json!({ "shift": null }));

        handle(
            &st,
            "wechat.shift.start",
            json!({ "operatorId": "op1", "at": 100 }),
        )
        .unwrap();
        let ended = handle(
            &st,
            "wechat.shift.end",
            json!({ "at": 200, "reason": "idle" }),
        )
        .unwrap();
        assert_eq!(ended["shift"]["endedAt"], 200);
        assert_eq!(ended["shift"]["endReason"], "idle");
        let current = handle(&st, "wechat.shift.current", json!({})).unwrap();
        assert_eq!(current, json!({ "shift": null }));

        // Switching operators closes the open shift with reason `switch`.
        handle(
            &st,
            "wechat.operators.create",
            create_params("op2", "Zhao", "operator"),
        )
        .unwrap();
        handle(
            &st,
            "wechat.shift.start",
            json!({ "operatorId": "op1", "at": 300 }),
        )
        .unwrap();
        let switched = handle(
            &st,
            "wechat.shift.start",
            json!({ "operatorId": "op2", "at": 400 }),
        )
        .unwrap();
        assert_eq!(switched["shift"]["operatorId"], "op2");
        assert_eq!(switched["shift"]["startedAt"], 400);
    }

    #[test]
    fn audit_rows_never_carry_the_payload_in_the_list() {
        let (_dir, st) = test_state();
        let id = handle(
            &st,
            "wechat.audit.append",
            json!({
                "kind": "login", "operatorId": "op1", "status": "ok",
                "payload": { "note": "shift started" }, "at": 100
            }),
        )
        .unwrap()["id"]
            .as_i64()
            .unwrap();
        let rows = handle(&st, "wechat.audit.list", json!({})).unwrap();
        let row = &rows["rows"][0];
        assert_eq!(row["id"].as_i64(), Some(id));
        assert_eq!(row["kind"], "login");
        assert_eq!(row["status"], "ok");
        assert_eq!(row["operatorId"], "op1");
        assert!(row.get("payload").is_none());
    }

    #[test]
    fn audit_list_clamps_the_limit_and_filters_by_operator() {
        let (_dir, st) = test_state();
        for index in 0..3 {
            handle(
                &st,
                "wechat.audit.append",
                json!({
                    "kind": "shift", "operatorId": if index == 0 { "op1" } else { "op2" },
                    "status": "ok", "at": 100 + index
                }),
            )
            .unwrap();
        }
        let scoped = handle(
            &st,
            "wechat.audit.list",
            json!({ "operatorId": "op1", "limit": 10 }),
        )
        .unwrap();
        assert_eq!(scoped["rows"].as_array().unwrap().len(), 1);
        let clamped = handle(&st, "wechat.audit.list", json!({ "limit": 0 })).unwrap();
        assert_eq!(clamped["rows"].as_array().unwrap().len(), 1);
        let all = handle(&st, "wechat.audit.list", json!({ "limit": 100_000 })).unwrap();
        assert_eq!(all["rows"].as_array().unwrap().len(), 3);
        assert_eq!(all["rows"][0]["operatorId"], "op2", "newest first");
    }

    #[test]
    fn invalid_requests_are_rejected() {
        let (_dir, st) = test_state();
        handle(
            &st,
            "wechat.operators.create",
            create_params("op1", "Li", "admin"),
        )
        .unwrap();
        let cases: Vec<(&str, &str, Value)> = vec![
            (
                "missing create id",
                "wechat.operators.create",
                json!({ "name": "Li", "role": "admin", "pinHash": "aa", "pinSalt": "bb" }),
            ),
            (
                "unknown create role",
                "wechat.operators.create",
                json!({
                    "id": "op2", "name": "Zhao", "role": "owner", "pinHash": "aa", "pinSalt": "bb"
                }),
            ),
            (
                "overlong create name",
                "wechat.operators.create",
                json!({
                    "id": "op2", "name": "x".repeat(81), "role": "admin", "pinHash": "aa", "pinSalt": "bb"
                }),
            ),
            (
                "missing pin hash",
                "wechat.operators.create",
                json!({ "id": "op2", "name": "Zhao", "role": "admin", "pinSalt": "bb" }),
            ),
            (
                "pin-less admin create",
                "wechat.operators.create",
                json!({ "id": "op2", "name": "Zhao", "role": "admin" }),
            ),
            (
                "unknown update role",
                "wechat.operators.update",
                json!({ "id": "op1", "role": "owner" }),
            ),
            (
                "non-boolean disabled",
                "wechat.operators.update",
                json!({ "id": "op1", "disabled": "yes" }),
            ),
            ("missing secret id", "wechat.operators.secret", json!({})),
            (
                "missing shift operator",
                "wechat.shift.start",
                json!({ "at": 100 }),
            ),
            (
                "negative shift at",
                "wechat.shift.start",
                json!({ "operatorId": "op1", "at": -1 }),
            ),
            (
                "missing shift end reason",
                "wechat.shift.end",
                json!({ "at": 100 }),
            ),
            (
                "unknown shift end reason",
                "wechat.shift.end",
                json!({ "at": 100, "reason": "lunch" }),
            ),
            (
                "missing audit kind",
                "wechat.audit.append",
                json!({ "status": "ok", "at": 100 }),
            ),
            (
                "missing audit status",
                "wechat.audit.append",
                json!({ "kind": "shift", "at": 100 }),
            ),
            (
                "missing audit at",
                "wechat.audit.append",
                json!({ "kind": "shift", "status": "ok" }),
            ),
            (
                "non-numeric audit limit",
                "wechat.audit.list",
                json!({ "limit": "ten" }),
            ),
        ];
        for (name, method, params) in cases {
            let error = super::handle(&st, method, params).expect_err(name);
            assert_eq!(error.code, 1002, "case `{name}` must be invalid params");
            assert_eq!(
                error.data,
                Some(json!({ "errorCode": "INVALID_PARAMS" })),
                "case `{name}` must map to INVALID_PARAMS"
            );
        }

        // Store-level refusals surface as internal errors, not success.
        let unknown_operator = handle(
            &st,
            "wechat.shift.start",
            json!({ "operatorId": "ghost", "at": 100 }),
        );
        assert_eq!(unknown_operator.expect_err("unknown operator").code, 1000);
        let duplicate = handle(
            &st,
            "wechat.operators.create",
            create_params("op1", "Li", "admin"),
        );
        assert_eq!(duplicate.expect_err("duplicate id").code, 1000);

        let unknown =
            handle(&st, "wechat.team.somethingElse", json!({})).expect_err("unknown team method");
        assert_eq!(unknown.code, 1004);
        assert_eq!(
            unknown.data,
            Some(json!({ "errorCode": "METHOD_NOT_FOUND" }))
        );
    }

    #[tokio::test]
    async fn team_rpc_methods_are_dispatched_through_the_host_router() {
        let dir = tempfile::tempdir().unwrap();
        let mut st = AppState::open(dir.path()).unwrap();
        st.handshook = true;
        let state = Arc::new(Mutex::new(st));
        let (tx, _rx) = mpsc::unbounded_channel();

        let created = handle_request(
            state.clone(),
            "wechat.operators.create",
            create_params("op1", "Li", "admin"),
            tx.clone(),
        )
        .await
        .unwrap();
        assert_eq!(created["operator"]["name"], "Li");

        let secret = handle_request(
            state.clone(),
            "wechat.operators.secret",
            json!({ "id": "op1" }),
            tx.clone(),
        )
        .await
        .unwrap();
        assert_eq!(secret["pinHash"], "aa");

        let started = handle_request(
            state.clone(),
            "wechat.shift.start",
            json!({ "operatorId": "op1", "at": 100 }),
            tx.clone(),
        )
        .await
        .unwrap();
        assert_eq!(started["shift"]["operatorId"], "op1");

        let appended = handle_request(
            state.clone(),
            "wechat.audit.append",
            json!({ "kind": "login", "operatorId": "op1", "status": "ok", "at": 100 }),
            tx.clone(),
        )
        .await
        .unwrap();
        assert!(appended["id"].as_i64().is_some());

        assert!(
            handle_request(state, "wechat.operators.bogus", json!({}), tx)
                .await
                .is_err()
        );
    }
}
