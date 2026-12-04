use crate::state::AppState;
use hayagriva::archive::{ArchivedStyle, locales};
use hayagriva::citationberg::{Locale, Style, json::Item};
use hayagriva::{
    BibliographyDriver, BibliographyRequest, BufWriteFormat, CitationItem, CitationRequest,
};
use std::sync::OnceLock;
use tauri::State;

use super::export::{build_bibtex_for_entry, build_csl_json_for_entry};

#[tauri::command]
pub async fn format_citation(
    state: State<'_, AppState>,
    entry_id: i64,
    format: String,
) -> Result<String, String> {
    format_entry_citation(&state.db, entry_id, &format).await
}

async fn format_entry_citation(
    db: &sqlx::SqlitePool,
    entry_id: i64,
    format: &str,
) -> Result<String, String> {
    match format {
        "latex" | "pandoc" => {
            let key: String = sqlx::query_scalar(
                "SELECT COALESCE(citekey, key) FROM entries WHERE id = ? AND is_deleted = 0",
            )
            .bind(entry_id)
            .fetch_optional(db)
            .await
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "Entry not found".to_string())?;
            if format == "latex" {
                Ok(format!(r"\cite{{{key}}}"))
            } else {
                Ok(format!("@{key}"))
            }
        }
        "bibtex" => build_bibtex_for_entry(db, entry_id)
            .await?
            .ok_or_else(|| "Unable to format this entry as BibTeX".to_string()),
        style_name @ ("apa" | "chicago" | "ieee" | "nature") => {
            let item = build_csl_json_for_entry(db, entry_id)
                .await?
                .ok_or_else(|| "Entry not found".to_string())?;
            render_reference(item, style_name)
        }
        _ => Err(format!("Unknown citation format: {format}")),
    }
}

fn render_reference(mut item: super::export::CslJson, style_name: &str) -> Result<String, String> {
    if let Some(date) = &mut item.issued {
        if date.date_parts.is_none() {
            date.date_parts = date
                .raw
                .as_deref()
                .and_then(crate::filename::extract_year)
                .and_then(|year| year.parse().ok())
                .map(|year| vec![vec![year]]);
        }
        date.raw = None;
        if date.date_parts.is_none() {
            item.issued = None;
        }
    }
    let mut value = serde_json::to_value(item).map_err(|error| error.to_string())?;
    // CSL-JSON represents missing fields by omission.
    fn omit_nulls(value: &mut serde_json::Value) {
        match value {
            serde_json::Value::Object(properties) => {
                properties.retain(|_, value| !value.is_null());
                properties.values_mut().for_each(omit_nulls);
            }
            serde_json::Value::Array(values) => values.iter_mut().for_each(omit_nulls),
            _ => {}
        }
    }
    omit_nulls(&mut value);
    let item: Item = serde_json::from_value(value).map_err(|error| error.to_string())?;
    let name = if style_name == "chicago" {
        "chicago-author-date"
    } else {
        style_name
    };
    let Some(Style::Independent(style)) = ArchivedStyle::by_name(name).map(|style| style.get())
    else {
        return Err(format!("Citation style {name} is unavailable."));
    };
    static LOCALES: OnceLock<Vec<Locale>> = OnceLock::new();
    let locales = LOCALES.get_or_init(locales);
    let mut driver = BibliographyDriver::new();
    driver.citation(CitationRequest::from_items(
        vec![CitationItem::with_entry(&item)],
        &style,
        locales,
    ));
    let rendered = driver.finish(BibliographyRequest {
        style: &style,
        locale: None,
        locale_files: locales,
    });
    let bibliography = rendered
        .bibliography
        .ok_or_else(|| "Citation bibliography is empty".to_string())?;
    let entry = bibliography
        .items
        .first()
        .ok_or_else(|| "Citation bibliography is empty".to_string())?;

    let mut text = String::new();
    if let Some(label) = &entry.first_field {
        label
            .write_buf(&mut text, BufWriteFormat::Plain)
            .map_err(|error| error.to_string())?;
        text.push(' ');
    }
    entry
        .content
        .write_buf(&mut text, BufWriteFormat::Plain)
        .map_err(|error| error.to_string())?;
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn renders_bibliography_from_backfilled_entry() -> anyhow::Result<()> {
        let library = tempfile::tempdir()?;
        let db = crate::db::connection::create_pool(&library.path().join("wren.db")).await?;
        crate::db::migrations::run_migrations(&db).await?;
        for key in ["article-one", "article-two"] {
            let id: i64 = sqlx::query_scalar(
                "INSERT INTO entries (key, item_type_id, title, date)
                 SELECT ?, id, 'Studying Wren', '2025-04-01' FROM item_types WHERE name = 'journalArticle'
                 RETURNING id",
            )
            .bind(key)
            .fetch_one(&db)
            .await?;
            sqlx::query(
                "INSERT INTO entry_creators (entry_id, creator_type_id, first_name, last_name)
                 SELECT ?, id, 'Jane', 'García' FROM creator_types WHERE name = 'author'",
            )
            .bind(id)
            .execute(&db)
            .await?;
        }
        crate::db::migrations::run_migrations(&db).await?;
        let keys: Vec<String> = sqlx::query_scalar("SELECT citekey FROM entries ORDER BY id")
            .fetch_all(&db)
            .await?;
        assert_eq!(keys, ["garcia2025studying", "garcia2025studying2"]);
        let duplicate =
            sqlx::query("UPDATE entries SET citekey = 'GARCIA2025STUDYING' WHERE id = 2")
                .execute(&db)
                .await;
        assert!(
            duplicate
                .unwrap_err()
                .as_database_error()
                .unwrap()
                .is_unique_violation()
        );

        assert_eq!(
            format_entry_citation(&db, 1, "latex").await,
            Ok(r"\cite{garcia2025studying}".into())
        );
        assert_eq!(
            format_entry_citation(&db, 1, "pandoc").await,
            Ok("@garcia2025studying".into())
        );
        let bibtex = format_entry_citation(&db, 1, "bibtex")
            .await
            .map_err(anyhow::Error::msg)?;
        assert!(bibtex.contains("@article{garcia2025studying,"));
        assert!(bibtex.contains("2025"));
        for style in ["apa", "chicago", "ieee", "nature"] {
            let reference = format_entry_citation(&db, 1, style)
                .await
                .map_err(anyhow::Error::msg)?;
            assert!(reference.contains("García"), "{style}: {reference}");
            assert!(reference.contains("2025"), "{style}: {reference}");
            assert!(
                reference.to_lowercase().contains("studying wren"),
                "{style}: {reference}"
            );
        }
        Ok(())
    }
}
