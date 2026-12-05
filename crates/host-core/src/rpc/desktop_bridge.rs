//! Shared desktop-dispatch bridge for host-gated tools (ADR 0349).
//!
//! Plugin, MCP, and native WeChat tools are not executed in host-core: the
//! desktop runner (Electron main) owns them. Host-core hands one approved
//! execution to the runner as a notification, parks a one-shot responder under
//! an execution id, and applies one deadline and one result mapping whatever
//! the provider is. Only the notification method and the timeout label differ.
//!
//! The module owns the pending-execution resolver too, so the provider
//! contract (`INVALID_PARAMS` / `NOT_FOUND`), the payload field set, and the
//! timeout label cannot drift apart from what the dispatch side sends.

use std::sync::Arc;

use serde_json::{json, Value};
use tokio::sync::{mpsc, Mutex};

use super::{emit_notification, rpc_err, AppState, JsonRpcError};
use crate::tools::{self, ToolsExecuteParams};

/// Which desktop-side executor answers one desktop-dispatched tool execution.
#[derive(Debug, Clone, Copy)]
pub(crate) enum DesktopProvider {
    /// `plugin_*` / `mcp_*` tools run by Electron main's plugin runtime.
    Plugin,
    /// Native `wechat_*` tools run by the WeChat data service through main.
    Wechat,
}

impl DesktopProvider {
    /// JSON-RPC notification method host-core emits for this provider.
    fn event(self) -> &'static str {
        match self {
            Self::Plugin => "plugins.execute",
            Self::Wechat => "wechat.execute",
        }
    }

    /// Label used in the timeout / absent-runner error message.
    fn label(self) -> &'static str {
        match self {
            Self::Plugin => "plugin",
            Self::Wechat => "wechat",
        }
    }
}

/// Hand one approved execution to the desktop runner and wait for its answer.
pub(crate) async fn execute_desktop_tool(
    state: &Arc<Mutex<AppState>>,
    tx: &mpsc::UnboundedSender<String>,
    p: &ToolsExecuteParams,
    timeout_ms: u64,
    session_mode: &str,
    provider: DesktopProvider,
) -> tools::ToolsExecuteResult {
    let started = std::time::Instant::now();
    let execution_id = uuid::Uuid::new_v4().to_string();
    let (otx, orx) = tokio::sync::oneshot::channel::<Value>();
    {
        let mut st = state.lock().await;
        st.desktop_execs.insert(execution_id.clone(), otx);
    }
    emit_notification(
        tx,
        provider.event(),
        json!({
            "executionId": execution_id,
            "sessionId": p.session_id,
            "turnId": p.turn_id,
            "toolCallId": p.tool_call_id,
            "toolName": p.tool_name,
            "args": p.args,
            // Durable session mode, not the sidecar-supplied field: ADR 0052
            // forbids a conflicting sidecar mode from authorizing a tool
            // (ADR 0211).
            "mode": session_mode,
            "planSafeActions": p.plan_safe_actions,
        }),
    )
    .await;

    let outcome = tokio::time::timeout(std::time::Duration::from_millis(timeout_ms), orx).await;
    let duration_ms = started.elapsed().as_millis() as u64;
    match outcome {
        Ok(Ok(resp)) => {
            let ok = resp.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
            let content = resp.get("content").cloned().unwrap_or(Value::Null);
            let error_code = resp
                .get("errorCode")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            tools::ToolsExecuteResult {
                tool_call_id: p.tool_call_id.clone(),
                ok,
                is_error: if ok { None } else { Some(true) },
                content,
                duration_ms,
                denied: None,
                error_code: if ok {
                    None
                } else {
                    Some(error_code.unwrap_or_else(|| "TOOL_FAILED".into()))
                },
                command_shell_id: None,
            }
        }
        _ => {
            let mut st = state.lock().await;
            st.desktop_execs.remove(&execution_id);
            tools::ToolsExecuteResult {
                tool_call_id: p.tool_call_id.clone(),
                ok: false,
                is_error: Some(true),
                content: json!({
                    "error": format!(
                        "{} tool dispatch timed out or no desktop runner is attached",
                        provider.label()
                    ),
                    "code": "TOOL_TIMEOUT"
                }),
                duration_ms,
                denied: None,
                error_code: Some("TOOL_TIMEOUT".into()),
                command_shell_id: None,
            }
        }
    }
}

/// Answer one desktop-dispatch execution: remove its responder and hand it the
/// resolver payload. Plugin and WeChat executions share the pending map, so one
/// helper keeps their resolver contract (`INVALID_PARAMS` / `NOT_FOUND`) from
/// drifting.
///
/// The responder is taken under the global state lock but answered outside it:
/// the send wakes the dispatch task, which needs that same lock to finish.
pub(crate) async fn resolve_desktop_execution(
    state: &Arc<Mutex<AppState>>,
    params: &Value,
) -> Result<Value, JsonRpcError> {
    let execution_id = params
        .get("executionId")
        .and_then(|v| v.as_str())
        .ok_or_else(|| rpc_err(1002, "executionId required", "INVALID_PARAMS"))?;
    let responder = {
        let mut st = state.lock().await;
        st.desktop_execs.remove(execution_id)
    };
    match responder {
        Some(sender) => {
            let _ = sender.send(params.clone());
            Ok(json!({ "ok": true }))
        }
        None => Err(rpc_err(1003, "unknown executionId", "NOT_FOUND")),
    }
}
