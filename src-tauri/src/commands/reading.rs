use crate::db::models::{Attachment, ReadingMetadata};
use crate::state::AppState;
use crate::sync::writer::sync_entry_json;
use tauri::State;

#[tauri::command]
pub async fn record_reading_position(
    state: State<'_, AppState>,
    entry_id: i64,
    page: Option<i64>,
    total_pages: Option<i64>,
) -> Result<ReadingMetadata, String> {
    let mut tx = state
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|error| error.to_string())?;
    let (reading, promoted) = update_position(&mut tx, entry_id, page, total_pages).await?;
    tx.commit().await.map_err(|error| error.to_string())?;

    if promoted {
        let library_path = state.library_path.read().await;
        sync_entry_json(&state.db, &library_path, entry_id).await;
    }
    Ok(reading)
}

async fn update_position(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    entry_id: i64,
    page: Option<i64>,
    total_pages: Option<i64>,
) -> Result<(ReadingMetadata, bool), String> {
    if page.is_some_and(|number| number < 1) || total_pages.is_some_and(|number| number < 1) {
        return Err("Page and total pages must be positive.".into());
    }
    let promoted = sqlx::query(
        "UPDATE entries SET reading_status = 'reading', date_modified = datetime('now')
         WHERE id = ? AND is_deleted = 0 AND reading_status = 'inbox'
           AND (? OR last_opened_at IS NULL)",
    )
    .bind(entry_id)
    .bind(page.is_none() && total_pages.is_none())
    .execute(&mut **tx)
    .await
    .map_err(|error| error.to_string())?
    .rows_affected()
        > 0;

    let reading = sqlx::query_as(
        "UPDATE entries SET
            last_read_page = CASE
                WHEN COALESCE(?2, last_read_page) > COALESCE(?3, total_pages)
                THEN COALESCE(?3, total_pages)
                ELSE COALESCE(?2, last_read_page)
            END,
            total_pages = COALESCE(?3, total_pages),
            last_opened_at = CASE WHEN ?2 IS NULL AND ?3 IS NULL OR last_opened_at IS NULL
                THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ELSE last_opened_at END
         WHERE id = ?1 AND is_deleted = 0
         RETURNING reading_status, last_read_page, total_pages, last_opened_at, citekey",
    )
    .bind(entry_id)
    .bind(page)
    .bind(total_pages)
    .fetch_optional(&mut **tx)
    .await
    .map_err(|error| error.to_string())?
    .ok_or_else(|| "Entry not found".to_string())?;

    Ok((reading, promoted))
}

#[tauri::command]
pub async fn get_or_create_reading_note(
    state: State<'_, AppState>,
    entry_id: i64,
) -> Result<Attachment, String> {
    let library_path = state.library_path.read().await;
    let (note_id, created) = ensure_reading_note(&state.db, &library_path, entry_id).await?;
    if created {
        sync_entry_json(&state.db, &library_path, entry_id).await;
    }
    drop(library_path);
    super::entries::get_attachment(state, note_id).await
}

async fn ensure_reading_note(
    pool: &sqlx::SqlitePool,
    library_path: &std::path::Path,
    entry_id: i64,
) -> Result<(i64, bool), String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|error| error.to_string())?;
    let entry_key: String =
        sqlx::query_scalar("SELECT key FROM entries WHERE id = ? AND is_deleted = 0")
            .bind(entry_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "Entry not found".to_string())?;
    if entry_key.is_empty()
        || entry_key == "."
        || entry_key == ".."
        || entry_key.contains(['/', '\\'])
    {
        return Err("Invalid entry key".into());
    }

    let note_key = format!("reading-note-{entry_key}");
    let existing: Option<i64> =
        sqlx::query_scalar("SELECT id FROM attachments WHERE entry_id = ? AND key = ?")
            .bind(entry_id)
            .bind(&note_key)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|error| error.to_string())?;

    let note_id = if let Some(id) = existing {
        id
    } else {
        let relative = format!("library/entries/{entry_key}/{note_key}.md");
        let dir = library_path
            .join("library")
            .join("entries")
            .join(&entry_key);
        std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
        crate::utils::validate_library_path(library_path, &dir)?;
        let path = library_path.join(&relative);

        // A prior interrupted creation may have left the Markdown file in place.
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                crate::utils::validate_library_path(library_path, &path)?;
            }
            Err(error) => return Err(error.to_string()),
        }

        sqlx::query_scalar(
            "INSERT INTO attachments (key, entry_id, attachment_type_id, title, file_path, markdown_path)
             SELECT ?, ?, id, 'Reading note', ?, ? FROM attachment_types WHERE name = 'note'
             RETURNING id",
        )
        .bind(&note_key)
        .bind(entry_id)
        .bind(&relative)
        .bind(&relative)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| error.to_string())?
    };

    tx.commit().await.map_err(|error| error.to_string())?;
    Ok((note_id, existing.is_none()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{connection::create_pool, migrations::run_migrations};

    #[tokio::test]
    async fn preserves_reading_note_and_page_across_opens() -> anyhow::Result<()> {
        let library = tempfile::tempdir()?;
        let db = create_pool(&library.path().join("wren.db")).await?;
        run_migrations(&db).await?;
        let entry_id: i64 = sqlx::query_scalar(
            "INSERT INTO entries (key, item_type_id, title)
             SELECT 'test-entry', id, 'Test paper' FROM item_types WHERE name = 'journalArticle'
             RETURNING id",
        )
        .fetch_one(&db)
        .await?;

        let (one, two) = tokio::join!(
            ensure_reading_note(&db, library.path(), entry_id),
            ensure_reading_note(&db, library.path(), entry_id),
        );
        let (first, first_created) = one.map_err(anyhow::Error::msg)?;
        let (second, second_created) = two.map_err(anyhow::Error::msg)?;
        assert_eq!(first, second);
        assert_ne!(first_created, second_created);
        let path: String = sqlx::query_scalar("SELECT markdown_path FROM attachments WHERE id = ?")
            .bind(first)
            .fetch_one(&db)
            .await?;
        std::fs::write(library.path().join(&path), "> A passage from page four")?;
        assert_eq!(
            ensure_reading_note(&db, library.path(), entry_id).await,
            Ok((first, false))
        );
        assert_eq!(
            std::fs::read_to_string(library.path().join(path))?,
            "> A passage from page four"
        );

        let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
        let (opened, promoted) = update_position(&mut tx, entry_id, None, None)
            .await
            .map_err(anyhow::Error::msg)?;
        assert!(promoted);
        assert_eq!(serde_json::to_value(opened)?["readingStatus"], "reading");
        update_position(&mut tx, entry_id, Some(4), Some(14))
            .await
            .map_err(anyhow::Error::msg)?;
        sqlx::query("UPDATE entries SET reading_status = 'read' WHERE id = ?")
            .bind(entry_id)
            .execute(&mut *tx)
            .await?;
        let (reopened, promoted) = update_position(&mut tx, entry_id, None, None)
            .await
            .map_err(anyhow::Error::msg)?;
        assert!(!promoted);
        let serialized = serde_json::to_value(reopened)?;
        assert_eq!(serialized["readingStatus"], "read");
        assert_eq!(serialized["lastReadPage"], 4);
        assert_eq!(serialized["totalPages"], 14);
        tx.commit().await?;
        Ok(())
    }
}
