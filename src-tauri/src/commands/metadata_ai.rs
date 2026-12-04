//! Tauri command: enqueue AI metadata extraction as a background job.

use crate::llm::sidecar::ChatGptSidecar;
use crate::state::AppState;
use tauri::State;

/// Enqueue a metadata extraction job for a single entry.
#[tauri::command]
pub(crate) async fn extract_metadata_with_ai(
    state: State<'_, AppState>,
    sidecar: State<'_, ChatGptSidecar>,
    entry_id: i64,
) -> Result<String, String> {
    super::llm::require_chatgpt(&state, &sidecar).await?;
    let payload = serde_json::json!({ "entryId": entry_id });

    let job_id = state
        .job_queue
        .enqueue(
            crate::jobs::types::JobType::MetadataExtract,
            Some(format!("Extract Metadata #{}", entry_id)),
            payload,
            0,
        )
        .await?;

    Ok(job_id)
}
