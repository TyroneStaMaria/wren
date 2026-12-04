use tempfile::tempdir;

use super::{
    Scope, Turn,
    actions::{self, Paper, Project, Question},
    companion_context::{ContextRequest, assemble},
    history, initialize, save_turn,
};
use crate::db::{connection::create_pool, migrations::run_migrations};

async fn library() -> anyhow::Result<(tempfile::TempDir, sqlx::SqlitePool)> {
    let library = tempdir()?;
    let db = create_pool(&library.path().join("wren.db")).await?;
    run_migrations(&db).await?;
    initialize(&db).await?;
    sqlx::raw_sql(
        "INSERT INTO entries (id, key, item_type_id, title)
         SELECT 8, 'paper', id, 'From sketches to robots' FROM item_types WHERE name = 'journalArticle';
         INSERT INTO collections (id, key, name) VALUES (4, 'swarm', 'Swarm interaction');
         INSERT INTO collection_entries (collection_id, entry_id) VALUES (4, 8);
         INSERT INTO project_questions (id, collection_id, code, text)
         VALUES (6, 4, 'RQ1', 'How do sketches guide a robot?');",
    )
    .execute(&db)
    .await?;
    Ok((library, db))
}

#[tokio::test]
async fn project_context_requires_turn_selection_and_reads_linked_files_live() -> anyhow::Result<()>
{
    let (library, db) = library().await?;
    let search_index = crate::search::SearchIndex::open_or_create(&library.path().join("text-index"))?;
    let linked = library.path().join("draft.tex");
    std::fs::write(&linked, "Initial draft")?;
    sqlx::query(
        "INSERT INTO project_artifacts (id, collection_id, kind, title, content_md, linked_file_path, include_in_ai_context)
         VALUES (1, 4, 'file', 'Manuscript', 'Old content', ?, 1),
                (2, 4, 'rough_note', 'Private note', 'Private content', NULL, 0)",
    ).bind(linked.to_str()).execute(&db).await?;
    let scope = Scope::Project { id: 4 };
    let mut request: ContextRequest = serde_json::from_value(serde_json::json!({
        "paper": false, "notes": false, "projectQuestions": false,
        "artifacts": [], "librarySearch": false, "organization": false, "history": false
    }))?;
    let blank = assemble(&db, library.path(), &search_index, scope, "What is the method?", &request).await?;
    assert_eq!(blank.model_context(), "");

    request.project_questions = true;
    request.artifacts = vec![1, 2];
    std::fs::write(linked, "Current draft describes sketches.")?;
    let approved = assemble(&db, library.path(), &search_index, scope, "What is the method?", &request).await?;
    assert_eq!(
        approved.model_context(),
        "\n\nSource [[1]] RQ1 — Swarm interaction\nHow do sketches guide a robot?\n\nSource [[2]] Linked file — Manuscript\nCurrent draft describes sketches.",
    );
    assert_eq!(
        approved.notices,
        ["A selected artifact is no longer available for AI context."]
    );
    Ok(())
}

#[tokio::test]
async fn saves_one_scoped_turn_and_changes_library_only_when_applied() -> anyhow::Result<()> {
    let (_library, db) = library().await?;
    let scope = Scope::Paper { id: 8 };
    let papers = [Paper {
        id: 8,
        title: "From sketches to robots".into(),
        citekey: None,
        doi: None,
    }];
    let projects = [Project {
        id: 4,
        name: "Swarm interaction".into(),
        description: None,
    }];
    let questions = [Question {
        id: 6,
        collection_id: 4,
        code: "RQ1".into(),
        text: "How do sketches guide a robot?".into(),
        notes: None,
    }];
    let answer = concat!(
        "This is relevant to your first question.\n```wren-actions\n",
        "[{\"kind\":\"addToProject\",\"entryId\":8,\"projectId\":4,\"questionId\":6},",
        "{\"kind\":\"tag\",\"entryId\":999,\"tag\":\"invalid target\"},",
        "{\"kind\":\"tag\",\"entryId\":8,\"tag\":\"robotics\"}]\n```"
    );
    for _ in 0..2 {
        save_turn(
            &db,
            Turn {
                scope,
                request_id: "request",
                last_message: None,
                question: "Which question fits?",
                passage: None,
                answer: actions::visible_text(answer),
                sources: vec![],
                notices: vec![],
                cards: actions::parse(answer, &papers, &projects, &questions),
            },
        )
        .await?;
    }
    let messages = history(&db, scope).await?;
    assert_eq!(
        messages
            .iter()
            .map(|message| message.content.as_str())
            .collect::<Vec<_>>(),
        [
            "Which question fits?",
            "This is relevant to your first question."
        ]
    );
    assert_eq!(history(&db, Scope::Project { id: 4 }).await?.len(), 0);
    let assistant = &messages[1];
    let cards = serde_json::to_value(&assistant.cards)?;
    assert_eq!(cards[0]["title"], "Add to Swarm interaction → RQ1");
    assert_eq!(cards[1]["title"], "Tag #robotics");
    let before: i64 = sqlx::query_scalar("SELECT count(*) FROM entry_question_links")
        .fetch_one(&db)
        .await?;
    assert_eq!(before, 0);

    for _ in 0..2 {
        assert_eq!(
            actions::resolve(&db, scope, assistant.id, 0, true).await?,
            Some(8)
        );
    }
    actions::resolve(&db, scope, assistant.id, 1, false).await?;
    actions::resolve(&db, scope, assistant.id, 1, true).await?;
    let links: Vec<(i64, i64)> =
        sqlx::query_as("SELECT entry_id, question_id FROM entry_question_links")
            .fetch_all(&db)
            .await?;
    assert_eq!(links, [(8, 6)]);
    let tags: i64 = sqlx::query_scalar("SELECT count(*) FROM tags")
        .fetch_one(&db)
        .await?;
    let saved_after = history(&db, scope).await?;
    let card_states = serde_json::to_value(&saved_after[1].cards)?;
    assert_eq!(card_states[0]["status"], "applied");
    assert_eq!(card_states[1]["status"], "ignored");
    assert_eq!(tags, 0);
    Ok(())
}

#[test]
fn stream_hides_partial_and_complete_action_fences() {
    assert_eq!(
        actions::visible_text("Use the method.\n```wren-"),
        "Use the method."
    );
    assert_eq!(
        actions::visible_text("Use the method.\n```wren-actions\n[{"),
        "Use the method."
    );
    assert_eq!(
        actions::visible_text("Use the method.\n```rust"),
        "Use the method.\n```rust"
    );
}
