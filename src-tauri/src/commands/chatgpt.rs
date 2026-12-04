use serde_json::json;
use tauri::State;

use crate::llm::provider::ModelInfo;
use crate::llm::sidecar::{ChatGptSidecar, Session};
use crate::state::AppState;

#[tauri::command]
pub(crate) async fn chatgpt_session(sidecar: State<'_, ChatGptSidecar>) -> Result<Session, String> {
    sidecar.session().await.map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn chatgpt_sign_in(
    sidecar: State<'_, ChatGptSidecar>,
    reconsent: bool,
) -> Result<(), String> {
    sidecar
        .action("/signin", Some(json!({ "reconsent": reconsent })))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn chatgpt_open_browser(sidecar: State<'_, ChatGptSidecar>) -> Result<(), String> {
    sidecar
        .action("/signin/open", None)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn chatgpt_complete_callback(
    sidecar: State<'_, ChatGptSidecar>,
    callback_url: String,
) -> Result<(), String> {
    sidecar
        .action(
            "/signin/complete-callback",
            Some(json!({ "callbackUrl": callback_url })),
        )
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn chatgpt_cancel_sign_in(
    sidecar: State<'_, ChatGptSidecar>,
) -> Result<(), String> {
    sidecar
        .action("/signin/cancel", None)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn chatgpt_disconnect(
    sidecar: State<'_, ChatGptSidecar>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    // Clear authorization for optional background AI on this device before revoking the grant.
    sqlx::query(
        "UPDATE settings SET value = 'false' WHERE key IN ('llm_auto_parse', 'ai_auto_metadata')",
    )
    .execute(&state.db)
    .await
    .map_err(|error| error.to_string())?;
    sidecar
        .action("/disconnect", None)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn chatgpt_list_models(
    sidecar: State<'_, ChatGptSidecar>,
) -> Result<Vec<ModelInfo>, String> {
    sidecar
        .list_models()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn chatgpt_open_usage(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url("https://chatgpt.com/settings/usage", None::<&str>)
        .map_err(|_| "Wren could not open your default browser.".to_string())
}
