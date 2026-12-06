//! Native WeChat tool family (ADR 0349).
//!
//! The five tools are declared to the agent regardless of connection state;
//! execution is forwarded through the shared desktop bridge to Electron main,
//! which answers from the WeChat data service. Host-core owns the policy: the
//! four read tools are low risk and Plan/Goal-readable, media is medium risk and
//! stays denied in the contract modes. Connection and media errors surface from
//! the runner unchanged; the shared dispatch deadline is re-labelled to the
//! family's own `WECHAT_TIMEOUT` (spec 5.4), while plugin and MCP keep
//! `TOOL_TIMEOUT`.

use std::sync::Arc;

use serde_json::{json, Value};
use tokio::sync::{mpsc, Mutex};

use super::desktop_bridge::{execute_desktop_tool, DesktopProvider};
use super::AppState;
use crate::tools::{ToolsExecuteParams, ToolsExecuteResult};

pub const TOOL_NAMES: [&str; 5] = [
    "wechat_list_sessions",
    "wechat_get_messages",
    "wechat_list_contacts",
    "wechat_search_messages",
    "wechat_get_media",
];

pub fn recognizes(name: &str) -> bool {
    TOOL_NAMES.contains(&name)
}

pub fn definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "wechat_list_sessions",
            "description": "List recent WeChat conversations. Read-only. Requires Settings -> WeChat. Returns sessions with key coverage; at most `limit` (default 50, max 100).",
            "risk": "low",
            "parameters": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100 }
                },
                "required": []
            }
        }),
        json!({
            "name": "wechat_get_messages",
            "description": "Read the most recent messages in one WeChat conversation. Read-only. Requires a prior connected account. At most `limit` messages (default 20, max 50); text is truncated.",
            "risk": "low",
            "parameters": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "sessionId": { "type": "string", "minLength": 1 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50 }
                },
                "required": ["sessionId"]
            }
        }),
        json!({
            "name": "wechat_list_contacts",
            "description": "List or search WeChat contacts. Read-only. Requires Settings -> WeChat. `query` matches display name, remark, nickname, alias, or username; at most `limit` contacts (default 20, max 50).",
            "risk": "low",
            "parameters": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "query": { "type": "string", "minLength": 1, "maxLength": 200 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50 }
                },
                "required": []
            }
        }),
        json!({
            "name": "wechat_search_messages",
            "description": "Search WeChat message bodies on the connected account. Read-only. Requires the WeChat search index. At most `limit` hits (default 10, max 20); snippets are truncated. Use wechat_get_messages for a session's history.",
            "risk": "low",
            "parameters": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "query": { "type": "string", "minLength": 1, "maxLength": 200 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 20 }
                },
                "required": ["query"]
            }
        }),
        json!({
            "name": "wechat_get_media",
            "description": "Read one WeChat image, voice, or video reference from a mediaId returned by wechat_get_messages. Images may return a bounded thumbnail; voice and video return metadata only. Read-only; medium risk.",
            "risk": "medium",
            "parameters": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "mediaId": { "type": "string", "minLength": 1 }
                },
                "required": ["mediaId"]
            }
        }),
    ]
}

/// Forward one WeChat tool call to the desktop runner through the shared
/// bridge. Recognition happens in the dispatcher; the fallback keeps a direct
/// caller from silently running an unrelated tool here.
pub async fn execute(
    state: &Arc<Mutex<AppState>>,
    tx: &mpsc::UnboundedSender<String>,
    p: &ToolsExecuteParams,
    timeout_ms: u64,
    session_mode: &str,
) -> ToolsExecuteResult {
    if !recognizes(&p.tool_name) {
        return ToolsExecuteResult {
            tool_call_id: p.tool_call_id.clone(),
            ok: false,
            is_error: Some(true),
            content: json!({"error": "unknown WeChat tool", "code": "TOOL_NOT_FOUND"}),
            duration_ms: 0,
            denied: None,
            error_code: Some("TOOL_NOT_FOUND".into()),
            command_shell_id: None,
        };
    }
    let mut result = execute_desktop_tool(
        state,
        tx,
        p,
        timeout_ms,
        session_mode,
        DesktopProvider::Wechat,
    )
    .await;
    // The shared bridge answers one provider-neutral deadline code. The WeChat
    // tool contract names its own (`WECHAT_TIMEOUT`, spec 5.4), so the family
    // re-labels only that outcome here; plugin and MCP keep `TOOL_TIMEOUT`.
    if result.error_code.as_deref() == Some("TOOL_TIMEOUT") {
        result.error_code = Some("WECHAT_TIMEOUT".into());
        if let Some(content) = result.content.as_object_mut() {
            content.insert("code".into(), json!("WECHAT_TIMEOUT"));
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use serde_json::{json, Value};
    use tokio::sync::{mpsc, Mutex};

    use super::super::desktop_bridge::{self, DesktopProvider};
    use super::super::handle_request;
    use super::{definitions, execute, recognizes, TOOL_NAMES};
    use crate::sessions;
    use crate::state::AppState;
    use crate::tools::ToolsExecuteParams;

    fn open_state() -> (tempfile::TempDir, Arc<Mutex<AppState>>) {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut app = AppState::open(dir.path()).expect("app state");
        app.handshook = true;
        (dir, Arc::new(Mutex::new(app)))
    }

    fn tool_params(tool_name: &str, args: Value) -> ToolsExecuteParams {
        serde_json::from_value(json!({
            "sessionId": "session-1",
            "toolCallId": "call-1",
            "toolName": tool_name,
            "args": args,
            "mode": "agent"
        }))
        .expect("valid ToolsExecuteParams fixture")
    }

    #[test]
    fn definitions_match_the_p1a_contract() {
        let defs = definitions();
        assert_eq!(defs.len(), 5);
        // `tools.list` publishes the definitions in this order, so the declared
        // name list and the definition list must stay aligned.
        let names: Vec<&str> = defs
            .iter()
            .map(|d| d["name"].as_str().expect("name"))
            .collect();
        assert_eq!(names, TOOL_NAMES);
        let media = defs
            .iter()
            .find(|d| d["name"] == "wechat_get_media")
            .unwrap();
        assert_eq!(media["risk"], "medium");
        let messages = defs
            .iter()
            .find(|d| d["name"] == "wechat_get_messages")
            .unwrap();
        assert_eq!(messages["parameters"]["required"], json!(["sessionId"]));
        assert_eq!(messages["risk"], "low");
        let list = defs
            .iter()
            .find(|d| d["name"] == "wechat_list_sessions")
            .unwrap();
        assert_eq!(list["risk"], "low");
        assert_eq!(list["parameters"]["required"], json!([]));
        let contacts = defs
            .iter()
            .find(|d| d["name"] == "wechat_list_contacts")
            .unwrap();
        assert_eq!(contacts["risk"], "low");
        assert_eq!(contacts["parameters"]["required"], json!([]));
        assert_eq!(
            contacts["parameters"]["properties"]["query"],
            json!({ "type": "string", "minLength": 1, "maxLength": 200 })
        );
        assert_eq!(
            contacts["parameters"]["properties"]["limit"],
            json!({ "type": "integer", "minimum": 1, "maximum": 50 })
        );
        let search = defs
            .iter()
            .find(|d| d["name"] == "wechat_search_messages")
            .unwrap();
        assert_eq!(search["risk"], "low");
        assert_eq!(search["parameters"]["required"], json!(["query"]));
        assert_eq!(
            search["parameters"]["properties"]["query"],
            json!({ "type": "string", "minLength": 1, "maxLength": 200 })
        );
        assert_eq!(
            search["parameters"]["properties"]["limit"],
            json!({ "type": "integer", "minimum": 1, "maximum": 20 })
        );
    }

    #[test]
    fn recognizes_exactly_the_declared_tool_family() {
        for name in TOOL_NAMES {
            assert!(recognizes(name), "{name} belongs to the family");
        }
        assert!(!recognizes("plugin_wechat_probe"));
        assert!(!recognizes("mcp_wechat"));
        assert!(!recognizes("Read"));
    }

    #[tokio::test]
    async fn unknown_names_fail_closed_with_tool_not_found() {
        let (_dir, state) = open_state();
        let (tx, _rx) = mpsc::unbounded_channel();
        let result = execute(
            &state,
            &tx,
            &tool_params("plugin_wechat_probe", json!({})),
            1_000,
            "agent",
        )
        .await;
        assert!(!result.ok);
        assert_eq!(result.error_code.as_deref(), Some("TOOL_NOT_FOUND"));
        assert_eq!(result.content["code"], "TOOL_NOT_FOUND");
    }

    /// The shared bridge reports one provider-neutral deadline code. The
    /// WeChat family answers `WECHAT_TIMEOUT` (spec 5.4); the plugin/MCP
    /// provider must keep the bridge code unchanged.
    #[tokio::test]
    async fn dispatch_timeout_is_relabelled_only_for_wechat() {
        let (_dir, state) = open_state();
        let (tx, _rx) = mpsc::unbounded_channel();
        let wechat = execute(
            &state,
            &tx,
            &tool_params("wechat_list_sessions", json!({})),
            1,
            "agent",
        )
        .await;
        assert!(!wechat.ok);
        assert_eq!(wechat.error_code.as_deref(), Some("WECHAT_TIMEOUT"));
        assert_eq!(wechat.content["code"], "WECHAT_TIMEOUT");
        assert!(
            wechat.content["error"]
                .as_str()
                .unwrap_or_default()
                .contains("wechat"),
            "the provider label stays in the message: {}",
            wechat.content
        );
        assert!(state.lock().await.desktop_execs.is_empty());

        let (plugin_tx, _plugin_rx) = mpsc::unbounded_channel();
        let plugin = desktop_bridge::execute_desktop_tool(
            &state,
            &plugin_tx,
            &tool_params("plugin_demo", json!({})),
            1,
            "agent",
            DesktopProvider::Plugin,
        )
        .await;
        assert_eq!(plugin.error_code.as_deref(), Some("TOOL_TIMEOUT"));
        assert_eq!(plugin.content["code"], "TOOL_TIMEOUT");
        assert!(state.lock().await.desktop_execs.is_empty());
    }

    /// Declared regardless of connection state: `tools.list` is where the
    /// agent learns the family exists, so a disconnected app must still list
    /// every tool (their calls then fail closed with `WECHAT_NOT_CONNECTED`).
    #[tokio::test]
    async fn tools_list_includes_all_five_wechat_tools() {
        let (_dir, state) = open_state();
        let listed = handle_request(state, "tools.list", json!({}), mpsc::unbounded_channel().0)
            .await
            .expect("tools.list");
        let names: Vec<&str> = listed["tools"]
            .as_array()
            .expect("tools array")
            .iter()
            .filter_map(|definition| definition["name"].as_str())
            .filter(|name| name.starts_with("wechat_"))
            .collect();
        assert_eq!(names, TOOL_NAMES);
    }

    /// A model-initiated call must reach the shared desktop bridge through the
    /// real `tools.execute` policy, admission, and dispatch path, and the
    /// resolver answer must come back as the tool result (spec 5.1, ADR 0349).
    /// The desktop runner is simulated at the RPC boundary only.
    #[tokio::test]
    async fn model_initiated_call_dispatches_through_the_shared_bridge() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut app = AppState::open(dir.path()).expect("app state");
        app.handshook = true;
        let session =
            sessions::create_session(&app.db, None, Some("agent".into()), None, None, None)
                .expect("session");
        sessions::configure_session_with_thinking(
            &app.db,
            &session.id,
            "agent",
            None,
            None,
            None,
            Some("auto"),
        )
        .expect("permission mode");
        let state = Arc::new(Mutex::new(app));
        let (tx, mut rx) = mpsc::unbounded_channel();
        let call_state = state.clone();
        let call = tokio::spawn(async move {
            handle_request(
                call_state,
                "tools.execute",
                json!({
                    "sessionId": session.id,
                    "toolCallId": "call-1",
                    "toolName": "wechat_list_sessions",
                    "args": {"limit": 10},
                    "mode": "agent"
                }),
                tx,
            )
            .await
        });
        let notification = loop {
            let raw = rx.recv().await.expect("a desktop notification");
            let value: Value = serde_json::from_str(&raw).expect("notification json");
            if value["method"] == "wechat.execute" {
                break value;
            }
        };
        assert_eq!(notification["params"]["toolName"], "wechat_list_sessions");
        assert_eq!(notification["params"]["args"], json!({"limit": 10}));
        // The durable session mode, not the sidecar-supplied field.
        assert_eq!(notification["params"]["mode"], "agent");
        let execution_id = notification["params"]["executionId"]
            .as_str()
            .expect("executionId")
            .to_string();
        let resolved = handle_request(
            state.clone(),
            "wechat.resolveExecution",
            json!({
                "executionId": execution_id,
                "ok": true,
                "content": {"text": "{\"sessions\":[]}"}
            }),
            mpsc::unbounded_channel().0,
        )
        .await
        .expect("resolve");
        assert_eq!(resolved["ok"], true);
        let result = call
            .await
            .expect("tools.execute task")
            .expect("tools.execute");
        assert_eq!(result["ok"], true, "{result}");
        assert_eq!(result["content"]["text"], "{\"sessions\":[]}");
        assert!(state.lock().await.desktop_execs.is_empty());
    }
}
