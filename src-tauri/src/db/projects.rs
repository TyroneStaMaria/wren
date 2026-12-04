use anyhow::Result;
use sqlx::SqlitePool;

/// Idempotent schema setup for Phase 5 Research Projects.
/// Runs after existing migrations and can be invoked safely multiple times.
pub async fn migrate_projects(pool: &SqlitePool) -> Result<()> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;

    let columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('collections')")
            .fetch_all(&mut *tx)
            .await?;

    for (column, definition) in [
        ("description", "TEXT"),
        (
            "status",
            "TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'writing', 'archived'))",
        ),
        ("is_project", "INTEGER NOT NULL DEFAULT 1"),
        ("matrix_table_key", "TEXT"),
    ] {
        if !columns.iter().any(|name| name == column) {
            sqlx::query(&format!(
                "ALTER TABLE collections ADD COLUMN {column} {definition}"
            ))
            .execute(&mut *tx)
            .await?;
        }
    }

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS project_questions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
            code TEXT NOT NULL,
            text TEXT NOT NULL,
            notes TEXT,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
        "#,
    )
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_project_questions_collection ON project_questions(collection_id, sort_order, id)",
    )
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS project_artifacts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
            kind TEXT NOT NULL CHECK(kind IN ('draft', 'rough_note', 'protocol', 'file')),
            title TEXT NOT NULL,
            content_md TEXT,
            linked_file_path TEXT,
            include_in_ai_context INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
        "#,
    )
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_project_artifacts_collection ON project_artifacts(collection_id, updated_at DESC)",
    )
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS entry_question_links (
            entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
            question_id INTEGER NOT NULL REFERENCES project_questions(id) ON DELETE CASCADE,
            relevance_note TEXT,
            PRIMARY KEY (entry_id, question_id)
        )
        "#,
    )
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_entry_question_links_question ON entry_question_links(question_id)",
    )
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(())
}
