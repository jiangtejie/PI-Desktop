//! Device-local WeChat connection record kept in the shared `kv` table.
//!
//! The record carries only the account data root, the consent timestamp,
//! versioned secret references, and the secret backend name. Key material
//! lives in the secret store under those refs and never enters this record,
//! so the record stays small and safe to read back through RPC.
//!
//! The record is deliberately kept out of `AppSettings`: a WeChat data root
//! and its keys are specific to one machine and account and must not be
//! synchronized between devices.

use super::{rpc_err, AppState, JsonRpcError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const NS: &str = "wechat";
const KEY: &str = "connection";
const KEY_RING_SECRET_REF_PREFIX: &str = "secret:app:wechat-key-ring-";
const IMAGE_KEYS_SECRET_REF_PREFIX: &str = "secret:app:wechat-image-keys-";
const MAX_DATA_ROOT_LEN: usize = 32_768;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConnectionConfig {
    pub version: u32,
    pub data_root: String,
    pub consented_at: String,
    pub key_ring_secret_ref: String,
    pub image_keys_secret_ref: Option<String>,
    pub secret_backend: String,
}

pub fn get(st: &AppState) -> Result<Option<Value>, JsonRpcError> {
    st.db
        .kv_get(NS, KEY)
        .map_err(|e| rpc_err(1000, e.to_string(), "INTERNAL"))
}

pub fn set(st: &AppState, value: Value) -> Result<(), JsonRpcError> {
    // `deny_unknown_fields` rejects any field a future record version might
    // add, so one build never silently drops data another build wrote.
    let config: ConnectionConfig = serde_json::from_value(value)
        .map_err(|e| rpc_err(1002, e.to_string(), "INVALID_PARAMS"))?;
    if config.version != 1
        || config.data_root.trim().is_empty()
        || config.data_root.len() > MAX_DATA_ROOT_LEN
        || config.consented_at.trim().is_empty()
        || !config
            .key_ring_secret_ref
            .starts_with(KEY_RING_SECRET_REF_PREFIX)
        || config
            .image_keys_secret_ref
            .as_deref()
            .is_some_and(|value| !value.starts_with(IMAGE_KEYS_SECRET_REF_PREFIX))
        || config.secret_backend.trim().is_empty()
    {
        return Err(rpc_err(
            1002,
            "invalid WeChat connection record",
            "INVALID_PARAMS",
        ));
    }
    let serialized =
        serde_json::to_value(&config).map_err(|e| rpc_err(1000, e.to_string(), "INTERNAL"))?;
    st.db
        .kv_set(NS, KEY, &serialized)
        .map_err(|e| rpc_err(1000, e.to_string(), "INTERNAL"))
}

pub fn clear(st: &AppState) -> Result<(), JsonRpcError> {
    st.db
        .kv_delete(NS, KEY)
        .map_err(|e| rpc_err(1000, e.to_string(), "INTERNAL"))
}

pub fn handle(st: &AppState, method: &str, params: Value) -> Result<Value, JsonRpcError> {
    match method {
        "wechat.connection.get" => Ok(json!({ "connection": get(st)? })),
        "wechat.connection.set" => {
            set(st, params)?;
            Ok(json!({ "ok": true }))
        }
        "wechat.connection.clear" => {
            clear(st)?;
            Ok(json!({ "ok": true }))
        }
        _ => Err(rpc_err(
            1002,
            "unknown WeChat connection method",
            "INVALID_PARAMS",
        )),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use tokio::sync::{mpsc, Mutex};

    use super::*;
    use crate::rpc::handle_request;

    #[test]
    fn connection_record_round_trips_and_clears_without_keys() {
        let dir = tempfile::tempdir().unwrap();
        let st = AppState::open(dir.path()).unwrap();
        let config = serde_json::json!({
            "version": 1,
            "dataRoot": "C:\\wechat\\account",
            "consentedAt": "2026-12-04T00:00:00Z",
            "keyRingSecretRef": "secret:app:wechat-key-ring-abc",
            "imageKeysSecretRef": null,
            "secretBackend": "file_fallback"
        });
        super::set(&st, config.clone()).unwrap();
        let stored = super::get(&st)
            .unwrap()
            .expect("record is stored after set");
        assert_eq!(stored, config);

        // The record must carry exactly the six reference-only fields. An
        // exact key set leaves no room for key material to be persisted and
        // fails if a field is ever added without updating this contract.
        let object = stored.as_object().expect("record is a JSON object");
        let mut keys: Vec<&str> = object.keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            [
                "consentedAt",
                "dataRoot",
                "imageKeysSecretRef",
                "keyRingSecretRef",
                "secretBackend",
                "version"
            ]
        );
        let serialized = serde_json::to_string(&stored).unwrap();
        assert!(!serialized.contains("passphrase"));

        super::clear(&st).unwrap();
        assert_eq!(super::get(&st).unwrap(), None);
    }

    #[test]
    fn set_rejects_each_invalid_connection_field_independently() {
        let dir = tempfile::tempdir().unwrap();
        let st = AppState::open(dir.path()).unwrap();
        let base = serde_json::json!({
            "version": 1,
            "dataRoot": "C:\\wechat",
            "consentedAt": "2026-12-04T00:00:00Z",
            "keyRingSecretRef": "secret:app:wechat-key-ring-abc",
            "imageKeysSecretRef": null,
            "secretBackend": "file_fallback"
        });
        let with = |field: &str, value: serde_json::Value| {
            let mut config = base.clone();
            config[field] = value;
            config
        };
        super::set(&st, base.clone()).expect("valid base record is accepted");

        let cases: Vec<(&str, serde_json::Value)> = vec![
            (
                "version other than 1",
                with("version", serde_json::json!(2)),
            ),
            ("empty dataRoot", with("dataRoot", serde_json::json!(""))),
            (
                "dataRoot over the size limit",
                with(
                    "dataRoot",
                    serde_json::json!("x".repeat(MAX_DATA_ROOT_LEN + 1)),
                ),
            ),
            (
                "empty consentedAt",
                with("consentedAt", serde_json::json!("")),
            ),
            (
                "empty keyRingSecretRef",
                with("keyRingSecretRef", serde_json::json!("")),
            ),
            (
                "imageKeysSecretRef without the image-keys prefix",
                with(
                    "imageKeysSecretRef",
                    serde_json::json!("secret:app:wechat-image-key-abc"),
                ),
            ),
            (
                "empty secretBackend",
                with("secretBackend", serde_json::json!("")),
            ),
            ("unknown field", with("keys", serde_json::json!({}))),
        ];

        for (name, config) in &cases {
            let error = super::set(&st, config.clone())
                .expect_err("invalid connection record must be rejected");
            assert_eq!(
                error.code, 1002,
                "case `{name}` must be rejected as an invalid parameter"
            );
            assert_eq!(
                error.data,
                Some(serde_json::json!({ "errorCode": "INVALID_PARAMS" })),
                "case `{name}` must map to INVALID_PARAMS"
            );
            assert_eq!(
                super::get(&st).unwrap(),
                Some(base.clone()),
                "case `{name}` must not overwrite the stored record"
            );
        }

        // The size limit rejects only records strictly over the cap.
        let mut at_limit = base.clone();
        at_limit["dataRoot"] = serde_json::json!("x".repeat(MAX_DATA_ROOT_LEN));
        super::set(&st, at_limit.clone()).expect("dataRoot at the size limit is accepted");
        assert_eq!(super::get(&st).unwrap(), Some(at_limit));
    }

    #[test]
    fn rejects_missing_secret_refs_and_unknown_fields() {
        let dir = tempfile::tempdir().unwrap();
        let st = AppState::open(dir.path()).unwrap();
        assert!(super::set(
            &st,
            serde_json::json!({
                "version": 1,
                "dataRoot": "C:\\wechat",
                "consentedAt": "2026-12-04T00:00:00Z",
                "keyRingSecretRef": "",
                "imageKeysSecretRef": null,
                "secretBackend": "file_fallback"
            })
        )
        .is_err());
        assert!(super::set(
            &st,
            serde_json::json!({
                "version": 1,
                "dataRoot": "C:\\wechat",
                "consentedAt": "2026-12-04T00:00:00Z",
                "keyRingSecretRef": "secret:app:wechat-key-ring-abc",
                "imageKeysSecretRef": null,
                "secretBackend": "file_fallback",
                "keys": {}
            })
        )
        .is_err());
    }

    #[tokio::test]
    async fn connection_rpc_methods_round_trip_through_the_host_router() {
        let dir = tempfile::tempdir().unwrap();
        let mut st = AppState::open(dir.path()).unwrap();
        st.handshook = true;
        let state = Arc::new(Mutex::new(st));
        let (tx, _rx) = mpsc::unbounded_channel();
        let config = serde_json::json!({
            "version": 1,
            "dataRoot": "C:\\wechat\\account",
            "consentedAt": "2026-12-04T00:00:00Z",
            "keyRingSecretRef": "secret:app:wechat-key-ring-abc",
            "imageKeysSecretRef": null,
            "secretBackend": "file_fallback"
        });

        let set = handle_request(
            state.clone(),
            "wechat.connection.set",
            config.clone(),
            tx.clone(),
        )
        .await
        .unwrap();
        assert_eq!(set, serde_json::json!({ "ok": true }));

        let got = handle_request(
            state.clone(),
            "wechat.connection.get",
            serde_json::json!({}),
            tx.clone(),
        )
        .await
        .unwrap();
        assert_eq!(got, serde_json::json!({ "connection": config }));

        // The record is device-local, so the generic settings surface must
        // neither expose nor merge it.
        let settings = handle_request(
            state.clone(),
            "settings.get",
            serde_json::json!({}),
            tx.clone(),
        )
        .await
        .unwrap();
        let settings_text = serde_json::to_string(&settings).unwrap();
        assert!(!settings_text.contains("dataRoot"));
        assert!(!settings_text.contains("keyRingSecretRef"));

        assert!(handle_request(
            state.clone(),
            "wechat.connection.unknown",
            serde_json::json!({}),
            tx.clone(),
        )
        .await
        .is_err());

        let cleared = handle_request(
            state.clone(),
            "wechat.connection.clear",
            serde_json::json!({}),
            tx.clone(),
        )
        .await
        .unwrap();
        assert_eq!(cleared, serde_json::json!({ "ok": true }));

        let after_clear = handle_request(state, "wechat.connection.get", serde_json::json!({}), tx)
            .await
            .unwrap();
        assert_eq!(after_clear, serde_json::json!({ "connection": null }));
    }
}
