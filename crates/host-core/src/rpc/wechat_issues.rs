//! Smart-issue RPC family (`wechat.issues.*`), schema v37.
//!
//! Host-core owns the issue tables; Main is the only client. The engine calls
//! `state.*` and `upsert` through the host bridge and the renderer-facing
//! methods (`watch.*`, `list`, `setStatus`) are proxied by Main, which derives
//! `accountKey` from the connection record. The renderer never supplies it, so
//! every handler validates the key before touching the store.
//!
//! `setStatus` also accepts the engine-only `expectedStatus` precondition (the
//! settle pass requires `open`); the renderer channel never forwards it, so
//! operator transitions stay unconditional.

use serde_json::{json, Value};

use super::{rpc_err, AppState, JsonRpcError};
use crate::db::IssueUpsertInput;

const ISSUE_TYPES: [&str; 7] = [
    "complaint",
    "aftersales",
    "logistics",
    "price",
    "inquiry",
    "suggestion",
    "other",
];
const ISSUE_STATUSES: [&str; 4] = ["open", "done", "stalled", "archived"];
const SEVERITIES: [&str; 3] = ["high", "normal", "low"];
const EVIDENCE_ROLES: [&str; 2] = ["anchor", "evidence"];
const ANALYSIS_METHODS: [&str; 2] = ["llm", "rule"];
const COVERAGES: [&str; 1] = ["truncated"];

const MAX_SESSION_ID_LEN: usize = 512;
const MAX_SESSION_TITLE_LEN: usize = 200;
const MAX_WATERMARK_IDS: usize = 200;
const MAX_WATERMARK_ID_LEN: usize = 64;
const MAX_EVIDENCE_ROWS: usize = 50;
const MAX_TITLE_CHARS: usize = 120;
const MAX_SUMMARY_CHARS: usize = 400;
const MAX_CUSTOMERS: usize = 32;
const MAX_CUSTOMER_CHARS: usize = 200;
const MAX_MESSAGE_ID_LEN: usize = 200;
const MAX_SENDER_CHARS: usize = 100;
const MAX_SNIPPET_CHARS: usize = 400;
const MAX_ERROR_CHARS: usize = 4_000;
const DEFAULT_LIST_LIMIT: i64 = 100;
const MAX_LIST_LIMIT: i64 = 500;

fn invalid(message: impl Into<String>) -> JsonRpcError {
    rpc_err(1002, message, "INVALID_PARAMS")
}

fn internal(error: anyhow::Error) -> JsonRpcError {
    rpc_err(1000, error.to_string(), "INTERNAL")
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

fn parse_statuses(params: &Value) -> Result<Vec<String>, JsonRpcError> {
    match params.get("statuses") {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(items)) => {
            let mut statuses = Vec::with_capacity(items.len());
            for item in items {
                let status = item
                    .as_str()
                    .ok_or_else(|| invalid("statuses must be strings"))?;
                if !ISSUE_STATUSES.contains(&status) {
                    return Err(invalid("unknown issue status"));
                }
                statuses.push(status.to_string());
            }
            Ok(statuses)
        }
        Some(_) => Err(invalid("statuses must be an array")),
    }
}

fn parse_limit(params: &Value) -> Result<i64, JsonRpcError> {
    match params.get("limit") {
        None | Some(Value::Null) => Ok(DEFAULT_LIST_LIMIT),
        Some(value) => value
            .as_i64()
            .map(|limit| limit.clamp(1, MAX_LIST_LIMIT))
            .ok_or_else(|| invalid("limit must be a number")),
    }
}

fn parse_watermark_ids(params: &Value) -> Result<Vec<String>, JsonRpcError> {
    let items = params
        .get("watermarkIds")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid("watermarkIds must be an array"))?;
    if items.len() > MAX_WATERMARK_IDS {
        return Err(invalid("too many watermark ids"));
    }
    let mut ids = Vec::with_capacity(items.len());
    for item in items {
        let id = item
            .as_str()
            .filter(|id| !id.is_empty() && id.len() <= MAX_WATERMARK_ID_LEN)
            .ok_or_else(|| invalid("watermark ids must be short strings"))?;
        ids.push(id.to_string());
    }
    Ok(ids)
}

/// Engine upsert payload checks. Bounds mirror the extraction contract so a
/// malformed model answer cannot stuff the table with unbounded text.
fn validate_upsert(input: &IssueUpsertInput) -> Result<(), JsonRpcError> {
    if input.session_id.trim().is_empty() || input.session_id.len() > MAX_SESSION_ID_LEN {
        return Err(invalid("invalid upsert session"));
    }
    if input.session_title.trim().is_empty() || input.session_title.len() > MAX_SESSION_TITLE_LEN {
        return Err(invalid("invalid upsert session title"));
    }
    if !ISSUE_TYPES.contains(&input.issue_type.as_str()) {
        return Err(invalid("unknown issue type"));
    }
    if input.title.trim().is_empty() || input.title.chars().count() > MAX_TITLE_CHARS {
        return Err(invalid("issue title out of bounds"));
    }
    if input.summary.chars().count() > MAX_SUMMARY_CHARS {
        return Err(invalid("issue summary out of bounds"));
    }
    if input
        .severity
        .as_deref()
        .is_some_and(|severity| !SEVERITIES.contains(&severity))
    {
        return Err(invalid("unknown issue severity"));
    }
    if input.customers.len() > MAX_CUSTOMERS
        || input
            .customers
            .iter()
            .any(|customer| customer.chars().count() > MAX_CUSTOMER_CHARS)
    {
        return Err(invalid("invalid issue customers"));
    }
    if input.anchor_message_id.trim().is_empty()
        || input.anchor_message_id.len() > MAX_MESSAGE_ID_LEN
        || input.anchor_at < 0
    {
        return Err(invalid("invalid issue anchor"));
    }
    if input.evidence.len() > MAX_EVIDENCE_ROWS {
        return Err(invalid("too many evidence rows"));
    }
    for point in &input.evidence {
        if point.message_id.trim().is_empty()
            || point.message_id.len() > MAX_MESSAGE_ID_LEN
            || point.created_at < 0
        {
            return Err(invalid("invalid evidence anchor"));
        }
        if !EVIDENCE_ROLES.contains(&point.role.as_str()) {
            return Err(invalid("unknown evidence role"));
        }
        if point.sender.chars().count() > MAX_SENDER_CHARS
            || point.snippet.chars().count() > MAX_SNIPPET_CHARS
        {
            return Err(invalid("evidence text out of bounds"));
        }
    }
    Ok(())
}

pub fn handle(st: &AppState, method: &str, params: Value) -> Result<Value, JsonRpcError> {
    let account = required_str(&params, "accountKey")?;
    match method {
        "wechat.issues.watch.list" => {
            let sessions = st.db.wechat_watch_list(account).map_err(internal)?;
            Ok(json!({ "sessions": sessions }))
        }
        "wechat.issues.watch.set" => {
            let session_id = required_str(&params, "sessionId")?;
            let title = required_str(&params, "sessionTitle")?;
            if session_id.len() > MAX_SESSION_ID_LEN || title.len() > MAX_SESSION_TITLE_LEN {
                return Err(invalid("invalid watch target"));
            }
            let watched = params
                .get("watched")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            st.db
                .wechat_watch_set(account, session_id, title, watched)
                .map_err(internal)?;
            let session = st
                .db
                .wechat_state_get(account, session_id)
                .map_err(internal)?;
            Ok(json!({ "session": session }))
        }
        "wechat.issues.list" => {
            let session_scope = optional_text(&params, "sessionId")?
                .map(str::trim)
                .filter(|value| !value.is_empty());
            let statuses = parse_statuses(&params)?;
            let limit = parse_limit(&params)?;
            // Polling only needs counts and badges; the evidence rows are the
            // bulk of the payload and only the open panel renders them.
            let include_evidence = optional_bool(&params, "includeEvidence")?.unwrap_or(true);
            let issues = st
                .db
                .wechat_issue_list(account, session_scope, &statuses, limit)
                .map_err(internal)?;
            let counts = st
                .db
                .wechat_issue_counts(account, session_scope)
                .map_err(internal)?;
            let mut issues = json!(issues);
            if !include_evidence {
                if let Some(rows) = issues.as_array_mut() {
                    for row in rows {
                        if let Some(object) = row.as_object_mut() {
                            object.insert("evidence".to_string(), Value::Array(Vec::new()));
                        }
                    }
                }
            }
            Ok(json!({ "issues": issues, "counts": counts }))
        }
        "wechat.issues.setStatus" => {
            let issue_id = required_str(&params, "issueId")?;
            let status = required_str(&params, "status")?;
            if !ISSUE_STATUSES.contains(&status) {
                return Err(invalid("unknown issue status"));
            }
            let auto_done = optional_bool(&params, "autoDone")?;
            let follow_up = optional_bool(&params, "followUp")?;
            let follow_up_at = optional_i64(&params, "followUpAt")?;
            if follow_up_at.is_some_and(|value| value < 0) {
                return Err(invalid("followUpAt must be an epoch timestamp"));
            }
            // Engine settle precondition: the transition applies only while
            // the row still holds `expectedStatus`, so a status the operator
            // already changed turns the engine write into a no-op. The
            // renderer channel never forwards this field, leaving operator
            // transitions unconditional.
            let expected_status = optional_enum(&params, "expectedStatus", &ISSUE_STATUSES)?;
            let issue = st
                .db
                .wechat_issue_set_status_with_flags(
                    account,
                    issue_id,
                    status,
                    auto_done,
                    follow_up,
                    follow_up_at,
                    expected_status,
                )
                .map_err(internal)?;
            Ok(json!({ "issue": issue }))
        }
        "wechat.issues.state.get" => {
            let session_id = required_str(&params, "sessionId")?;
            let state = st
                .db
                .wechat_state_get(account, session_id)
                .map_err(internal)?;
            Ok(json!({ "state": state }))
        }
        "wechat.issues.state.set" => {
            let session_id = required_str(&params, "sessionId")?;
            let session_title = required_str(&params, "sessionTitle")?;
            if session_id.len() > MAX_SESSION_ID_LEN || session_title.len() > MAX_SESSION_TITLE_LEN
            {
                return Err(invalid("invalid analysis state target"));
            }
            let watermark_ms = optional_i64(&params, "watermarkMs")?
                .ok_or_else(|| invalid("watermarkMs required"))?;
            if watermark_ms < 0 {
                return Err(invalid("watermarkMs must be an epoch timestamp"));
            }
            let watermark_ids = parse_watermark_ids(&params)?;
            let last_analyzed_at = optional_i64(&params, "lastAnalyzedAt")?;
            if last_analyzed_at.is_some_and(|value| value < 0) {
                return Err(invalid("lastAnalyzedAt must be an epoch timestamp"));
            }
            let last_method = optional_enum(&params, "lastMethod", &ANALYSIS_METHODS)?;
            let last_error = optional_text(&params, "lastError")?;
            if last_error.is_some_and(|value| value.chars().count() > MAX_ERROR_CHARS) {
                return Err(invalid("lastError out of bounds"));
            }
            let last_coverage = optional_enum(&params, "lastCoverage", &COVERAGES)?;
            st.db
                .wechat_state_set(
                    account,
                    session_id,
                    session_title,
                    watermark_ms,
                    &watermark_ids,
                    last_analyzed_at,
                    last_method,
                    last_error,
                    last_coverage,
                )
                .map_err(internal)?;
            let state = st
                .db
                .wechat_state_get(account, session_id)
                .map_err(internal)?;
            Ok(json!({ "state": state }))
        }
        "wechat.issues.upsert" => {
            // `accountKey` is host-injected and not part of the record shape;
            // strip it before the strict deserialization so an engine that
            // sends an unknown field fails instead of silently losing it.
            let mut object = params
                .as_object()
                .cloned()
                .ok_or_else(|| invalid("params must be an object"))?;
            object.remove("accountKey");
            let input: IssueUpsertInput = serde_json::from_value(Value::Object(object))
                .map_err(|error| invalid(error.to_string()))?;
            validate_upsert(&input)?;
            let issue = st
                .db
                .wechat_issue_upsert(account, input)
                .map_err(internal)?;
            Ok(json!({ "issue": issue }))
        }
        _ => Err(rpc_err(
            1004,
            "unknown wechat.issues method",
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

    fn upsert_params(account: &str, session: &str) -> Value {
        json!({
            "accountKey": account,
            "sessionId": session,
            "sessionTitle": "Studio",
            "type": "inquiry",
            "title": "Ask about sizing",
            "summary": "Customer asked for the size chart.",
            "customers": ["Li Wei"],
            "anchorMessageId": "srv:9",
            "anchorAt": 1_796_000_100_000_i64,
            "evidence": [{
                "messageId": "srv:9",
                "role": "anchor",
                "sender": "Li Wei",
                "snippet": "size chart?",
                "createdAt": 1_796_000_100_000_i64
            }]
        })
    }

    fn assert_invalid(error: JsonRpcError, case: &str) {
        assert_eq!(error.code, 1002, "case `{case}` must be invalid params");
        assert_eq!(
            error.data,
            Some(json!({ "errorCode": "INVALID_PARAMS" })),
            "case `{case}` must map to INVALID_PARAMS"
        );
    }

    #[test]
    fn watch_set_and_list_round_trip() {
        let (_dir, st) = test_state();
        let set = handle(
            &st,
            "wechat.issues.watch.set",
            json!({ "accountKey": "acct", "sessionId": "s1", "sessionTitle": "Studio", "watched": true }),
        )
        .unwrap();
        assert_eq!(set["session"]["sessionId"], "s1");
        assert_eq!(set["session"]["watched"], true);
        assert_eq!(set["session"]["watermarkMs"], 0);

        let list = handle(
            &st,
            "wechat.issues.watch.list",
            json!({ "accountKey": "acct" }),
        )
        .unwrap();
        let sessions = list["sessions"].as_array().unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0]["sessionTitle"], "Studio");

        // Accounts never see each other's watch lists.
        let other = handle(
            &st,
            "wechat.issues.watch.list",
            json!({ "accountKey": "other" }),
        )
        .unwrap();
        assert!(other["sessions"].as_array().unwrap().is_empty());

        let unwatched = handle(
            &st,
            "wechat.issues.watch.set",
            json!({ "accountKey": "acct", "sessionId": "s1", "sessionTitle": "Studio", "watched": false }),
        )
        .unwrap();
        assert_eq!(unwatched["session"]["watched"], false);
        let list = handle(
            &st,
            "wechat.issues.watch.list",
            json!({ "accountKey": "acct" }),
        )
        .unwrap();
        assert_eq!(list["sessions"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn state_get_and_set_round_trip_without_flipping_watched() {
        let (_dir, st) = test_state();
        let missing = handle(
            &st,
            "wechat.issues.state.get",
            json!({ "accountKey": "acct", "sessionId": "s1" }),
        )
        .unwrap();
        assert_eq!(missing, json!({ "state": null }));

        let set = handle(
            &st,
            "wechat.issues.state.set",
            json!({
                "accountKey": "acct",
                "sessionId": "s1",
                "sessionTitle": "Studio",
                "watermarkMs": 1_796_000_100_000_i64,
                "watermarkIds": ["srv:9", "srv:10"],
                "lastAnalyzedAt": 1_796_000_100_000_i64,
                "lastMethod": "llm",
                "lastCoverage": "truncated"
            }),
        )
        .unwrap();
        assert_eq!(set["state"]["watermarkMs"], 1_796_000_100_000_i64);
        assert_eq!(set["state"]["watermarkIds"], json!(["srv:9", "srv:10"]));
        assert_eq!(set["state"]["lastMethod"], "llm");
        assert_eq!(set["state"]["lastCoverage"], "truncated");
        assert_eq!(
            set["state"]["watched"], false,
            "a state write for an unlisted conversation must not start watching it"
        );

        // A watched conversation keeps its flag through a state write.
        handle(
            &st,
            "wechat.issues.watch.set",
            json!({ "accountKey": "acct", "sessionId": "s2", "sessionTitle": "Other", "watched": true }),
        )
        .unwrap();
        handle(
            &st,
            "wechat.issues.state.set",
            json!({
                "accountKey": "acct",
                "sessionId": "s2",
                "sessionTitle": "Other",
                "watermarkMs": 42,
                "watermarkIds": []
            }),
        )
        .unwrap();
        let watches = handle(
            &st,
            "wechat.issues.watch.list",
            json!({ "accountKey": "acct" }),
        )
        .unwrap();
        let watched: Vec<&Value> = watches["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|row| row["sessionId"] == "s2")
            .collect();
        assert_eq!(watched.len(), 1);
        assert_eq!(watched[0]["watched"], true);
    }

    #[test]
    fn upsert_creates_and_merges_with_evidence() {
        let (_dir, st) = test_state();
        let created = handle(&st, "wechat.issues.upsert", upsert_params("acct", "s1")).unwrap();
        let issue = &created["issue"];
        assert_eq!(issue["status"], "open");
        assert_eq!(issue["type"], "inquiry");
        assert_eq!(issue["customers"], json!(["Li Wei"]));
        assert_eq!(issue["anchorMessageId"], "srv:9");
        assert_eq!(issue["evidence"].as_array().unwrap().len(), 1);
        assert_eq!(issue["evidence"][0]["sender"], "Li Wei");
        let issue_id = issue["id"].as_str().unwrap().to_string();
        assert!(!issue_id.is_empty());

        let mut merge = upsert_params("acct", "s1");
        merge["existingIssueId"] = json!(issue_id);
        merge["title"] = json!("Sizing chart request");
        merge["anchorMessageId"] = json!("srv:5");
        merge["anchorAt"] = json!(1_796_000_050_000_i64);
        merge["evidence"] = json!([
            { "messageId": "srv:5", "role": "anchor", "sender": "Li Wei", "snippet": "which size?", "createdAt": 1_796_000_050_000_i64 },
            { "messageId": "srv:9", "role": "evidence", "sender": "Li Wei", "snippet": "size chart?", "createdAt": 1_796_000_100_000_i64 }
        ]);
        let merged = handle(&st, "wechat.issues.upsert", merge).unwrap();
        let merged = &merged["issue"];
        assert_eq!(merged["id"], json!(issue_id), "the merge keeps the issue");
        assert_eq!(merged["title"], "Sizing chart request");
        assert_eq!(merged["anchorMessageId"], "srv:5", "earliest anchor wins");
        assert_eq!(merged["anchorAt"], 1_796_000_050_000_i64);
        assert_eq!(merged["evidence"].as_array().unwrap().len(), 2);

        let counts = handle(&st, "wechat.issues.list", json!({ "accountKey": "acct" })).unwrap();
        assert_eq!(counts["counts"]["open"], 1);
        assert_eq!(counts["issues"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn list_can_skip_evidence_payloads() {
        let (_dir, st) = test_state();
        handle(&st, "wechat.issues.upsert", upsert_params("acct", "s1")).unwrap();

        let full = handle(&st, "wechat.issues.list", json!({ "accountKey": "acct" })).unwrap();
        assert_eq!(full["issues"][0]["evidence"].as_array().unwrap().len(), 1);

        let lean = handle(
            &st,
            "wechat.issues.list",
            json!({ "accountKey": "acct", "includeEvidence": false }),
        )
        .unwrap();
        assert_eq!(lean["issues"][0]["evidence"].as_array().unwrap().len(), 0);
        assert_eq!(lean["issues"][0]["title"], full["issues"][0]["title"]);
        assert_eq!(lean["issues"][0]["id"], full["issues"][0]["id"]);
        assert_eq!(lean["counts"]["open"], 1);

        let rejected = handle(
            &st,
            "wechat.issues.list",
            json!({ "accountKey": "acct", "includeEvidence": "no" }),
        );
        assert!(rejected.is_err(), "a non-boolean flag is rejected");
    }

    #[test]
    fn set_status_applies_operator_and_engine_transitions() {
        let (_dir, st) = test_state();
        let created = handle(&st, "wechat.issues.upsert", upsert_params("acct", "s1")).unwrap();
        let issue_id = created["issue"]["id"].as_str().unwrap().to_string();

        let done = handle(
            &st,
            "wechat.issues.setStatus",
            json!({ "accountKey": "acct", "issueId": issue_id, "status": "done", "autoDone": true, "followUp": true, "followUpAt": 1_796_000_200_000_i64 }),
        )
        .unwrap();
        assert_eq!(done["issue"]["status"], "done");
        assert_eq!(done["issue"]["autoDone"], true);
        assert_eq!(done["issue"]["followUp"], true);
        assert_eq!(done["issue"]["followUpAt"], 1_796_000_200_000_i64);
        let resolved = done["issue"]["resolvedAt"]
            .as_i64()
            .expect("resolved stamp");
        assert!(resolved > 0);

        // Archiving a resolved issue leaves the resolved stamp untouched.
        let archived = handle(
            &st,
            "wechat.issues.setStatus",
            json!({ "accountKey": "acct", "issueId": issue_id, "status": "archived" }),
        )
        .unwrap();
        assert_eq!(archived["issue"]["status"], "archived");
        assert_eq!(archived["issue"]["resolvedAt"], json!(resolved));

        // Reopening clears the stamp and counts the reopen exactly once.
        for _ in 0..2 {
            let reopened = handle(
                &st,
                "wechat.issues.setStatus",
                json!({ "accountKey": "acct", "issueId": issue_id, "status": "open" }),
            )
            .unwrap();
            assert_eq!(reopened["issue"]["status"], "open");
            assert_eq!(reopened["issue"]["resolvedAt"], Value::Null);
        }
        let after = handle(&st, "wechat.issues.list", json!({ "accountKey": "acct" })).unwrap();
        assert_eq!(after["issues"][0]["reopenCount"], 1);

        // Unknown ids and other accounts get a null result, not a row.
        let foreign = handle(
            &st,
            "wechat.issues.setStatus",
            json!({ "accountKey": "other", "issueId": issue_id, "status": "done" }),
        )
        .unwrap();
        assert_eq!(foreign, json!({ "issue": null }));
        let missing = handle(
            &st,
            "wechat.issues.setStatus",
            json!({ "accountKey": "acct", "issueId": "nope", "status": "done" }),
        )
        .unwrap();
        assert_eq!(missing, json!({ "issue": null }));
    }

    #[test]
    fn expected_status_turns_a_settle_write_into_a_no_op() {
        let (_dir, st) = test_state();
        let created = handle(&st, "wechat.issues.upsert", upsert_params("acct", "s1")).unwrap();
        let issue_id = created["issue"]["id"].as_str().unwrap().to_string();

        // The operator closes the issue before the settle pass runs.
        let done = handle(
            &st,
            "wechat.issues.setStatus",
            json!({ "accountKey": "acct", "issueId": issue_id, "status": "done" }),
        )
        .unwrap();
        let resolved = done["issue"]["resolvedAt"]
            .as_i64()
            .expect("resolved stamp");

        // A settle write that still expects an open row must not overwrite the
        // operator's transition: it is a no-op, not an error.
        let guarded = handle(
            &st,
            "wechat.issues.setStatus",
            json!({
                "accountKey": "acct", "issueId": issue_id, "status": "stalled",
                "autoDone": true, "followUp": true, "expectedStatus": "open"
            }),
        )
        .unwrap();
        assert_eq!(
            guarded,
            json!({ "issue": null }),
            "the guard finds no open row"
        );
        let listed = handle(&st, "wechat.issues.list", json!({ "accountKey": "acct" })).unwrap();
        let row = &listed["issues"][0];
        assert_eq!(
            row["status"], "done",
            "the operator status survives the settle write"
        );
        assert_eq!(
            row["resolvedAt"],
            json!(resolved),
            "the resolved stamp is unchanged"
        );
        assert_eq!(row["reopenCount"], 0, "no reopen is counted");
        assert_eq!(row["autoDone"], false);
        assert_eq!(row["followUp"], false);

        // A matching precondition still applies, and an operator write stays
        // unconditional regardless of the stored status.
        let matching = handle(
            &st,
            "wechat.issues.setStatus",
            json!({ "accountKey": "acct", "issueId": issue_id, "status": "done", "autoDone": true, "expectedStatus": "done" }),
        )
        .unwrap();
        assert_eq!(matching["issue"]["status"], "done");
        assert_eq!(matching["issue"]["autoDone"], true);
        let reopened = handle(
            &st,
            "wechat.issues.setStatus",
            json!({ "accountKey": "acct", "issueId": issue_id, "status": "open" }),
        )
        .unwrap();
        assert_eq!(reopened["issue"]["status"], "open");
        assert_eq!(reopened["issue"]["reopenCount"], 1);
    }

    #[test]
    fn list_filters_scopes_and_clamps() {
        let (_dir, st) = test_state();
        let first = handle(&st, "wechat.issues.upsert", upsert_params("acct", "s1")).unwrap();
        let first_id = first["issue"]["id"].as_str().unwrap().to_string();
        let mut second = upsert_params("acct", "s2");
        second["title"] = json!("Late delivery complaint");
        second["type"] = json!("logistics");
        second["anchorMessageId"] = json!("srv:12");
        second["anchorAt"] = json!(1_796_000_200_000_i64);
        second["evidence"] = json!([
            { "messageId": "srv:12", "role": "anchor", "sender": "Wang Fang", "snippet": "where is my parcel?", "createdAt": 1_796_000_200_000_i64 }
        ]);
        let second = handle(&st, "wechat.issues.upsert", second).unwrap();
        let second_id = second["issue"]["id"].as_str().unwrap().to_string();
        handle(
            &st,
            "wechat.issues.setStatus",
            json!({ "accountKey": "acct", "issueId": second_id, "status": "done" }),
        )
        .unwrap();

        let scoped = handle(
            &st,
            "wechat.issues.list",
            json!({ "accountKey": "acct", "sessionId": "s1" }),
        )
        .unwrap();
        assert_eq!(scoped["issues"].as_array().unwrap().len(), 1);
        assert_eq!(scoped["issues"][0]["id"], json!(first_id));
        assert_eq!(
            scoped["counts"],
            json!({ "open": 1, "done": 0, "stalled": 0, "archived": 0 })
        );

        let done_only = handle(
            &st,
            "wechat.issues.list",
            json!({ "accountKey": "acct", "statuses": ["done", "stalled"] }),
        )
        .unwrap();
        assert_eq!(done_only["issues"].as_array().unwrap().len(), 1);
        assert_eq!(done_only["issues"][0]["id"], json!(second_id));
        // Counts describe the whole scope, not the status filter.
        assert_eq!(
            done_only["counts"],
            json!({ "open": 1, "done": 1, "stalled": 0, "archived": 0 })
        );

        // limit is clamped into 1..=500 instead of erroring.
        let clamped_low = handle(
            &st,
            "wechat.issues.list",
            json!({ "accountKey": "acct", "limit": 0 }),
        )
        .unwrap();
        assert_eq!(clamped_low["issues"].as_array().unwrap().len(), 1);
        let clamped_high = handle(
            &st,
            "wechat.issues.list",
            json!({ "accountKey": "acct", "limit": 100_000 }),
        )
        .unwrap();
        assert_eq!(clamped_high["issues"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn invalid_requests_are_rejected() {
        let (_dir, st) = test_state();
        let cases: Vec<(&str, &str, Value)> = vec![
            ("missing account key", "wechat.issues.watch.list", json!({})),
            (
                "empty watch title",
                "wechat.issues.watch.set",
                json!({ "accountKey": "acct", "sessionId": "s1", "sessionTitle": "  ", "watched": true }),
            ),
            (
                "overlong watch title",
                "wechat.issues.watch.set",
                json!({ "accountKey": "acct", "sessionId": "s1", "sessionTitle": "x".repeat(201) }),
            ),
            (
                "unknown status filter",
                "wechat.issues.list",
                json!({ "accountKey": "acct", "statuses": ["pending"] }),
            ),
            (
                "non-numeric limit",
                "wechat.issues.list",
                json!({ "accountKey": "acct", "limit": "ten" }),
            ),
            (
                "unknown status transition",
                "wechat.issues.setStatus",
                json!({ "accountKey": "acct", "issueId": "i1", "status": "pending" }),
            ),
            (
                "unknown expected status",
                "wechat.issues.setStatus",
                json!({ "accountKey": "acct", "issueId": "i1", "status": "done", "expectedStatus": "pending" }),
            ),
            (
                "missing watermark ids",
                "wechat.issues.state.set",
                json!({ "accountKey": "acct", "sessionId": "s1", "sessionTitle": "Studio", "watermarkMs": 1 }),
            ),
            (
                "too many watermark ids",
                "wechat.issues.state.set",
                json!({
                    "accountKey": "acct", "sessionId": "s1", "sessionTitle": "Studio", "watermarkMs": 1,
                    "watermarkIds": (0..201).map(|index| format!("m{index}")).collect::<Vec<_>>()
                }),
            ),
            (
                "overlong watermark id",
                "wechat.issues.state.set",
                json!({
                    "accountKey": "acct", "sessionId": "s1", "sessionTitle": "Studio", "watermarkMs": 1,
                    "watermarkIds": ["x".repeat(65)]
                }),
            ),
            (
                "unknown analysis method",
                "wechat.issues.state.set",
                json!({
                    "accountKey": "acct", "sessionId": "s1", "sessionTitle": "Studio", "watermarkMs": 1,
                    "watermarkIds": [], "lastMethod": "magic"
                }),
            ),
        ];
        for (name, method, params) in cases {
            let error = handle(&st, method, params).expect_err(name);
            assert_invalid(error, name);
        }

        let mut bad_upserts: Vec<(&str, Value)> = Vec::new();
        let mut unknown_type = upsert_params("acct", "s1");
        unknown_type["type"] = json!("gossip");
        bad_upserts.push(("unknown issue type", unknown_type));
        let mut long_title = upsert_params("acct", "s1");
        long_title["title"] = json!("标".repeat(121));
        bad_upserts.push(("overlong title", long_title));
        let mut long_summary = upsert_params("acct", "s1");
        long_summary["summary"] = json!("x".repeat(401));
        bad_upserts.push(("overlong summary", long_summary));
        let mut too_much_evidence = upsert_params("acct", "s1");
        too_much_evidence["evidence"] = Value::Array(
            (0..51)
                .map(|index| {
                    json!({
                        "messageId": format!("m{index}"),
                        "role": "evidence",
                        "sender": "Li Wei",
                        "snippet": "s",
                        "createdAt": 1_796_000_100_000_i64
                    })
                })
                .collect(),
        );
        bad_upserts.push(("too many evidence rows", too_much_evidence));
        let mut unknown_field = upsert_params("acct", "s1");
        unknown_field["titleHtml"] = json!("<b>bold</b>");
        bad_upserts.push(("unknown upsert field", unknown_field));
        let mut bad_role = upsert_params("acct", "s1");
        bad_role["evidence"] = json!([
            { "messageId": "srv:9", "role": "quote", "sender": "Li Wei", "snippet": "s", "createdAt": 1_796_000_100_000_i64 }
        ]);
        bad_upserts.push(("unknown evidence role", bad_role));
        let mut missing_summary = upsert_params("acct", "s1");
        missing_summary.as_object_mut().unwrap().remove("summary");
        bad_upserts.push(("missing summary", missing_summary));
        for (name, params) in bad_upserts {
            let error = handle(&st, "wechat.issues.upsert", params).expect_err(name);
            assert_invalid(error, name);
        }

        let unknown = handle(
            &st,
            "wechat.issues.somethingElse",
            json!({ "accountKey": "acct" }),
        )
        .expect_err("unknown method");
        assert_eq!(unknown.code, 1004);
        assert_eq!(
            unknown.data,
            Some(json!({ "errorCode": "METHOD_NOT_FOUND" }))
        );
    }

    #[tokio::test]
    async fn issue_rpc_methods_are_dispatched_through_the_host_router() {
        let dir = tempfile::tempdir().unwrap();
        let mut st = AppState::open(dir.path()).unwrap();
        st.handshook = true;
        let state = Arc::new(Mutex::new(st));
        let (tx, _rx) = mpsc::unbounded_channel();

        let set = handle_request(
            state.clone(),
            "wechat.issues.watch.set",
            json!({ "accountKey": "acct", "sessionId": "s1", "sessionTitle": "Studio", "watched": true }),
            tx.clone(),
        )
        .await
        .unwrap();
        assert_eq!(set["session"]["watched"], true);

        let created = handle_request(
            state.clone(),
            "wechat.issues.upsert",
            upsert_params("acct", "s1"),
            tx.clone(),
        )
        .await
        .unwrap();
        assert_eq!(created["issue"]["status"], "open");

        let listed = handle_request(
            state.clone(),
            "wechat.issues.list",
            json!({ "accountKey": "acct" }),
            tx.clone(),
        )
        .await
        .unwrap();
        assert_eq!(listed["issues"].as_array().unwrap().len(), 1);
        assert_eq!(listed["counts"]["open"], 1);

        assert!(handle_request(
            state,
            "wechat.issues.bogus",
            json!({ "accountKey": "acct" }),
            tx,
        )
        .await
        .is_err());
    }
}
