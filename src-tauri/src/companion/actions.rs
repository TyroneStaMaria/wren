use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use super::{Message, Scope};

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Proposal {
    AddToProject {
        entry_id: i64,
        project_id: i64,
        question_id: Option<i64>,
    },
    Tag {
        entry_id: i64,
        tag: String,
    },
    SetDoi {
        entry_id: i64,
        doi: String,
    },
}

impl Proposal {
    fn entry_id(&self) -> i64 {
        match self {
            Self::AddToProject { entry_id, .. }
            | Self::Tag { entry_id, .. }
            | Self::SetDoi { entry_id, .. } => *entry_id,
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Card {
    title: String,
    paper: String,
    current_doi: Option<String>,
    proposal: Proposal,
    status: Status,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Pending,
    Applied,
    Ignored,
}

pub(crate) const MARKER: &str = "\n```wren-actions";

pub(crate) fn visible_text(text: &str) -> &str {
    if let Some((answer, _)) = text.split_once(MARKER) {
        return answer;
    }
    // A stream event can end in the middle of the opening fence.
    (1..MARKER.len())
        .rev()
        .find(|&length| text.ends_with(&MARKER[..length]))
        .map_or(text, |length| &text[..text.len() - length])
}

pub(crate) fn parse(
    response: &str,
    papers: &[Paper],
    projects: &[Project],
    questions: &[Question],
) -> Vec<Card> {
    let Some((_, data)) = response.split_once(MARKER) else {
        return vec![];
    };
    let data = data.trim();
    let Some(json) = data.strip_suffix("```") else {
        return vec![];
    };
    let Ok(proposals) = serde_json::from_str::<Vec<serde_json::Value>>(json) else {
        return vec![];
    };
    proposals
        .into_iter()
        .take(8)
        .filter_map(|value| serde_json::from_value(value).ok())
        .filter_map(|proposal: Proposal| {
            let paper = papers
                .iter()
                .find(|paper| paper.id == proposal.entry_id())?;
            let title = match &proposal {
                Proposal::AddToProject {
                    project_id,
                    question_id,
                    ..
                } => {
                    let project = projects.iter().find(|project| project.id == *project_id)?;
                    let mut title = format!("Add to {}", project.name);
                    if let Some(id) = question_id {
                        let question = questions.iter().find(|question| {
                            question.id == *id && question.collection_id == *project_id
                        })?;
                        title.push_str(&format!(" → {}", question.code));
                    }
                    title
                }
                Proposal::Tag { tag, .. } => {
                    if tag.trim() != tag
                        || tag.is_empty()
                        || tag.chars().count() > 64
                        || tag.chars().any(char::is_control)
                    {
                        return None;
                    }
                    format!("Tag #{tag}")
                }
                Proposal::SetDoi { doi, .. } => {
                    let doi_pattern =
                        regex::Regex::new(r"(?i)^10\.[0-9]{4,9}/[^\s\p{C}]+$").unwrap();
                    if doi.len() > 250
                        || !doi_pattern.is_match(doi)
                        || paper
                            .doi
                            .as_deref()
                            .is_some_and(|value| value.eq_ignore_ascii_case(doi))
                    {
                        return None;
                    }
                    format!("Set DOI to {doi}")
                }
            };
            Some(Card {
                title,
                paper: paper.title.clone(),
                current_doi: paper.doi.clone(),
                proposal,
                status: Status::Pending,
            })
        })
        .collect()
}

#[derive(sqlx::FromRow, Serialize)]
pub(crate) struct Paper {
    pub id: i64,
    pub title: String,
    pub citekey: Option<String>,
    pub doi: Option<String>,
}

#[derive(sqlx::FromRow, Serialize)]
pub(crate) struct Project {
    pub id: i64,
    pub name: String,
    pub description: Option<String>,
}

#[derive(sqlx::FromRow, Serialize)]
pub(crate) struct Question {
    pub id: i64,
    pub collection_id: i64,
    pub code: String,
    pub text: String,
    pub notes: Option<String>,
}

pub(crate) async fn resolve(
    db: &SqlitePool,
    scope: Scope,
    message_id: i64,
    card_index: usize,
    apply: bool,
) -> anyhow::Result<Option<i64>> {
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    let (entry, collection) = match scope {
        Scope::Paper { id } => (Some(id), None),
        Scope::Project { id } => (None, Some(id)),
    };
    let details: String = sqlx::query_scalar(
        "SELECT m.details FROM companion_messages m JOIN companion_threads t ON t.id = m.thread_id
         WHERE m.id = ? AND m.role = 'assistant' AND t.entry_id IS ? AND t.collection_id IS ?",
    )
    .bind(message_id)
    .bind(entry)
    .bind(collection)
    .fetch_one(&mut *tx)
    .await?;
    let mut message: Message = serde_json::from_str(&details)?;
    let card = message
        .cards
        .get_mut(card_index)
        .ok_or_else(|| anyhow::anyhow!("Action not found."))?;
    let entry_id = card.proposal.entry_id();
    if !matches!(card.status, Status::Pending) {
        return Ok(matches!(card.status, Status::Applied).then_some(entry_id));
    }

    if apply {
        let title: String =
            sqlx::query_scalar("SELECT title FROM entries WHERE id = ? AND is_deleted = 0")
                .bind(entry_id)
                .fetch_one(&mut *tx)
                .await?;
        anyhow::ensure!(
            title == card.paper,
            "The paper changed. Ask for a new proposal."
        );
        match &card.proposal {
            Proposal::Tag { tag, .. } => {
                sqlx::query("INSERT OR IGNORE INTO tags (name) VALUES (?)")
                    .bind(tag)
                    .execute(&mut *tx)
                    .await?;
                sqlx::query(
                    "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id)
                     SELECT ?, id FROM tags WHERE name = ? COLLATE NOCASE",
                )
                .bind(entry_id)
                .bind(tag)
                .execute(&mut *tx)
                .await?;
            }
            Proposal::AddToProject {
                project_id,
                question_id,
                ..
            } => {
                let active: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM collections WHERE id = ? AND is_project = 1)",
                )
                .bind(project_id)
                .fetch_one(&mut *tx)
                .await?;
                anyhow::ensure!(active, "The project is no longer available.");
                sqlx::query(
                    "INSERT OR IGNORE INTO collection_entries (collection_id, entry_id, order_index)
                     VALUES (?1, ?2, (SELECT COALESCE(MAX(order_index), 0) + 1
                         FROM collection_entries WHERE collection_id = ?1))",
                )
                .bind(project_id).bind(entry_id).execute(&mut *tx).await?;
                if let Some(id) = question_id {
                    let current: bool = sqlx::query_scalar(
                        "SELECT EXISTS (SELECT 1 FROM project_questions WHERE id = ? AND collection_id = ?)",
                    )
                    .bind(id).bind(project_id).fetch_one(&mut *tx).await?;
                    anyhow::ensure!(
                        current,
                        "The research question is no longer available in this project."
                    );
                    sqlx::query("INSERT OR IGNORE INTO entry_question_links (entry_id, question_id) VALUES (?, ?)")
                        .bind(entry_id).bind(id).execute(&mut *tx).await?;
                }
            }
            Proposal::SetDoi { doi, .. } => {
                let current: Option<String> = sqlx::query_scalar(
                    "SELECT ef.value FROM entry_fields ef JOIN fields f ON f.id = ef.field_id
                     WHERE ef.entry_id = ? AND f.name = 'DOI'",
                )
                .bind(entry_id)
                .fetch_optional(&mut *tx)
                .await?
                .flatten();
                anyhow::ensure!(
                    current == card.current_doi,
                    "The DOI changed. Ask for a new proposal."
                );
                sqlx::query(
                    "INSERT INTO entry_fields (entry_id, field_id, value)
                     SELECT ?, id, ? FROM fields WHERE name = 'DOI'
                     ON CONFLICT (entry_id, field_id) DO UPDATE SET value = excluded.value",
                )
                .bind(entry_id)
                .bind(doi)
                .execute(&mut *tx)
                .await?;
            }
        }
        sqlx::query("UPDATE entries SET date_modified = datetime('now') WHERE id = ?")
            .bind(entry_id)
            .execute(&mut *tx)
            .await?;
    }
    card.status = if apply {
        Status::Applied
    } else {
        Status::Ignored
    };
    sqlx::query("UPDATE companion_messages SET details = ? WHERE id = ?")
        .bind(serde_json::to_string(&message)?)
        .bind(message_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(apply.then_some(entry_id))
}
