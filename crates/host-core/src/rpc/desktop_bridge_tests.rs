//! Contract tests for the shared desktop-dispatch bridge (ADR 0349).
//!
//! Plugin/MCP and the native WeChat tool family share one execution id, one
//! pending map, one deadline, and one result mapping. These tests pin the
//! notification method, the payload field set, the resolver path, and the
//! timeout label so the extraction cannot drift either provider.

use std::sync::Arc;

use serde_json::{json, Value};
use tokio::sync::{mpsc, Mutex};

use super::{handle_request, DesktopProvider};
use crate::state::AppState;
use crate::tools::ToolsExecuteParams;

fn dispatch_params(value: Value) -> ToolsExecuteParams {
    serde_json::from_value(value).expect("valid ToolsExecuteParams fixture")
}

fn open_state() -> (tempfile::TempDir, Arc<Mutex<AppState>>) {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut st = AppState::open(dir.path()).expect("app state");
    st.handshook = true;
    (dir, Arc::new(Mutex::new(st)))
}

fn payload_keys(value: &Value) -> Vec<String> {
    let mut keys: Vec<String> = value["params"]
        .as_object()
        .expect("notification params")
        .keys()
        .cloned()
        .collect();
    keys.sort();
    keys
}

#[tokio::test]
async fn wechat_desktop_dispatch_resolves_through_the_shared_bridge() {
    let (_dir, state) = open_state();
    let (tx, mut rx) = mpsc::unbounded_channel();
    let params = dispatch_params(json!({
        "sessionId": "session-1",
        "toolCallId": "call-1",
        "toolName": "wechat_list_sessions",
        "args": {},
        "mode": "agent"
    }));
    let dispatch_state = state.clone();
    let dispatch_tx = tx.clone();
    let task = tokio::spawn(async move {
        super::execute_desktop_tool(
            &dispatch_state,
            &dispatch_tx,
            &params,
            1_000,
            "agent",
            DesktopProvider::Wechat,
        )
        .await
    });
    let notification = rx.recv().await.expect("notification");
    let value: Value = serde_json::from_str(&notification).expect("notification json");
    assert_eq!(value["method"], "wechat.execute");
    assert_eq!(value["params"]["sessionId"], "session-1");
    assert_eq!(value["params"]["toolCallId"], "call-1");
    assert_eq!(value["params"]["toolName"], "wechat_list_sessions");
    // The durable session mode, not the sidecar-supplied field.
    assert_eq!(value["params"]["mode"], "agent");
    let execution_id = value["params"]["executionId"]
        .as_str()
        .expect("executionId")
        .to_string();
    let response = json!({
        "executionId": execution_id,
        "ok": true,
        "content": {"text": "{\"sessions\":[]}"}
    });
    let resolved = handle_request(
        state.clone(),
        "wechat.resolveExecution",
        response,
        mpsc::unbounded_channel().0,
    )
    .await
    .expect("resolve");
    assert_eq!(resolved["ok"], true);
    let result = task.await.expect("dispatch task");
    assert!(result.ok);
    assert_eq!(result.content["text"], "{\"sessions\":[]}");
    assert!(state.lock().await.desktop_execs.is_empty());
}

#[tokio::test]
async fn plugin_desktop_dispatch_keeps_its_execute_contract() {
    let (_dir, state) = open_state();
    let (tx, mut rx) = mpsc::unbounded_channel();
    let params = dispatch_params(json!({
        "sessionId": "session-2",
        "turnId": "turn-2",
        "toolCallId": "call-2",
        "toolName": "plugin_demo_tool",
        "args": {"action": "run"},
        "mode": "agent",
        "planSafeActions": ["run"]
    }));
    let dispatch_state = state.clone();
    let dispatch_tx = tx.clone();
    let task = tokio::spawn(async move {
        super::execute_desktop_tool(
            &dispatch_state,
            &dispatch_tx,
            &params,
            1_000,
            "plan",
            DesktopProvider::Plugin,
        )
        .await
    });
    let notification = rx.recv().await.expect("notification");
    let value: Value = serde_json::from_str(&notification).expect("notification json");
    assert_eq!(value["method"], "plugins.execute");
    // Field set and values are the Electron-main contract; neither may grow or
    // change when a provider is added.
    assert_eq!(
        payload_keys(&value),
        [
            "args",
            "executionId",
            "mode",
            "planSafeActions",
            "sessionId",
            "toolCallId",
            "toolName",
            "turnId",
        ]
    );
    assert_eq!(value["params"]["sessionId"], "session-2");
    assert_eq!(value["params"]["turnId"], "turn-2");
    assert_eq!(value["params"]["toolCallId"], "call-2");
    assert_eq!(value["params"]["toolName"], "plugin_demo_tool");
    assert_eq!(value["params"]["args"]["action"], "run");
    assert_eq!(value["params"]["mode"], "plan");
    assert_eq!(value["params"]["planSafeActions"], json!(["run"]));
    let execution_id = value["params"]["executionId"]
        .as_str()
        .expect("executionId")
        .to_string();
    let response = json!({
        "executionId": execution_id,
        "ok": true,
        "content": {"text": "plugin result"}
    });
    let resolved = handle_request(
        state.clone(),
        "plugins.resolveExecution",
        response,
        mpsc::unbounded_channel().0,
    )
    .await
    .expect("resolve");
    assert_eq!(resolved["ok"], true);
    let result = task.await.expect("dispatch task");
    assert!(result.ok);
    assert_eq!(result.content["text"], "plugin result");
}

#[tokio::test]
async fn wechat_desktop_dispatch_times_out_with_the_wechat_label() {
    let (_dir, state) = open_state();
    let (tx, _rx) = mpsc::unbounded_channel();
    let params = dispatch_params(json!({
        "sessionId": "session-3",
        "toolCallId": "call-3",
        "toolName": "wechat_get_messages",
        "args": {"sessionId": "session-1"},
        "mode": "agent"
    }));
    let result =
        super::execute_desktop_tool(&state, &tx, &params, 1, "agent", DesktopProvider::Wechat)
            .await;
    assert!(!result.ok);
    assert_eq!(result.error_code.as_deref(), Some("TOOL_TIMEOUT"));
    assert_eq!(
        result.content["error"],
        "wechat tool dispatch timed out or no desktop runner is attached"
    );
    assert!(state.lock().await.desktop_execs.is_empty());
}
