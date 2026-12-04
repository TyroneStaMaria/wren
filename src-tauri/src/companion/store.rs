use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use super::{Passage, Source, actions::Card};

#[derive(Clone, Copy, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Scope {
    Paper { id: i64 },
    Project { id: i64 },
}

impl Scope {
    fn ids(self) -> (Option<i64>, Option<i64>) {
        match self {
            Self::Paper { id } => (Some(id), None),
            Self::Project { id } => (None, Some(id)),
        }
    }
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Role {
    User,
    Assistant,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Message {
    pub id: i64,
    pub role: Role,
    pub content: String,
    pub passage: Option<Passage>,
    pub figure_page: Option<u32>,
    pub sources: Vec<Source>,
    pub notices: Vec<String>,
    pub cards: Vec<Card>,
}

pub(crate) async fn initialize(db: &SqlitePool) -> anyhow::Result<()> {
    sqlx::raw_sql(
        "CREATE TABLE IF NOT EXISTS companion_threads (
            id INTEGER PRIMARY KEY,
            entry_id INTEGER UNIQUE REFERENCES entries(id) ON DELETE CASCADE,
            collection_id INTEGER UNIQUE REFERENCES collections(id) ON DELETE CASCADE,
            CHECK ((entry_id IS NULL) <> (collection_id IS NULL))
        );
        CREATE TABLE IF NOT EXISTS companion_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            thread_id INTEGER NOT NULL REFERENCES companion_threads(id) ON DELETE CASCADE,
            request_id TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
            content TEXT NOT NULL,
            details TEXT NOT NULL,
            UNIQUE (thread_id, request_id, role)
        );
        CREATE INDEX IF NOT EXISTS idx_companion_messages_thread ON companion_messages(thread_id, id);",
    )
    .execute(db)
    .await?;
    Ok(())
}

pub(crate) async fn history(db: &SqlitePool, scope: Scope) -> anyhow::Result<Vec<Message>> {
    let (entry, collection) = scope.ids();
    let rows: Vec<(i64, String, String)> = sqlx::query_as(
        "SELECT m.id, m.content, m.details FROM companion_messages m
         JOIN companion_threads t ON t.id = m.thread_id
         WHERE t.entry_id IS ? AND t.collection_id IS ? ORDER BY m.id",
    )
    .bind(entry)
    .bind(collection)
    .fetch_all(db)
    .await?;
    rows.into_iter()
        .map(|(id, content, details)| {
            let mut message: Message = serde_json::from_str(&details)?;
            message.id = id;
            message.content = content;
            Ok(message)
        })
        .collect()
}

pub(crate) struct Turn<'a> {
    pub scope: Scope,
    pub request_id: &'a str,
    pub last_message: Option<i64>,
    pub question: &'a str,
    pub passage: Option<Passage>,
    pub answer: &'a str,
    pub sources: Vec<Source>,
    pub notices: Vec<String>,
    pub cards: Vec<Card>,
}

pub(crate) async fn save_turn(db: &SqlitePool, turn: Turn<'_>) -> anyhow::Result<()> {
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    let (entry, collection) = turn.scope.ids();
    sqlx::query("INSERT OR IGNORE INTO companion_threads (entry_id, collection_id) VALUES (?, ?)")
        .bind(entry)
        .bind(collection)
        .execute(&mut *tx)
        .await?;
    let thread: i64 = sqlx::query_scalar(
        "SELECT id FROM companion_threads WHERE entry_id IS ? AND collection_id IS ?",
    )
    .bind(entry)
    .bind(collection)
    .fetch_one(&mut *tx)
    .await?;
    let duplicate: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM companion_messages WHERE thread_id = ? AND request_id = ?)",
    )
    .bind(thread)
    .bind(turn.request_id)
    .fetch_one(&mut *tx)
    .await?;
    if duplicate {
        return Ok(());
    }

    let head: Option<i64> =
        sqlx::query_scalar("SELECT max(id) FROM companion_messages WHERE thread_id = ?")
            .bind(thread)
            .fetch_one(&mut *tx)
            .await?;
    anyhow::ensure!(
        head == turn.last_message,
        "This conversation changed. Reload the chat and send your message again."
    );
    let user = Message {
        id: 0,
        role: Role::User,
        content: String::new(),
        figure_page: turn
            .passage
            .as_ref()
            .filter(|p| p.image_url.is_some())
            .map(|p| p.page),
        passage: turn.passage,
        sources: vec![],
        notices: vec![],
        cards: vec![],
    };
    let assistant = Message {
        id: 0,
        role: Role::Assistant,
        content: String::new(),
        passage: None,
        figure_page: None,
        sources: turn.sources,
        notices: turn.notices,
        cards: turn.cards,
    };
    for (role, content, details) in [
        ("user", turn.question, user),
        ("assistant", turn.answer, assistant),
    ] {
        sqlx::query(
            "INSERT INTO companion_messages (thread_id, request_id, role, content, details)
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(thread)
        .bind(turn.request_id)
        .bind(role)
        .bind(content)
        .bind(serde_json::to_string(&details)?)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}
