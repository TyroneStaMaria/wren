use sqlx::{Sqlite, Transaction};

pub fn valid_citekey(value: &str) -> bool {
    let mut bytes = value.bytes();
    value.len() <= 128
        && bytes
            .next()
            .is_some_and(|byte| byte.is_ascii_alphanumeric())
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || b"_-:.".contains(&byte))
}

/// Assign a key while holding the SQLite writer lock. Existing keys stay stable.
pub async fn assign_citekey(
    tx: &mut Transaction<'_, Sqlite>,
    entry_id: i64,
    preferred: Option<&str>,
) -> Result<(), sqlx::Error> {
    let (title, date, citekey, author): (String, Option<String>, Option<String>, Option<String>) =
        sqlx::query_as(
            "SELECT e.title, e.date, e.citekey,
                (SELECT COALESCE(NULLIF(ec.last_name, ''), NULLIF(ec.name, ''), ec.first_name)
                 FROM entry_creators ec JOIN creator_types ct ON ct.id = ec.creator_type_id
                 WHERE ec.entry_id = e.id
                 ORDER BY (ct.name <> 'author'), ec.sort_order, ec.id LIMIT 1)
             FROM entries e WHERE e.id = ?",
        )
        .bind(entry_id)
        .fetch_one(&mut **tx)
        .await?;
    if citekey.is_some() {
        return Ok(());
    }

    let base = preferred.filter(|key| valid_citekey(key)).map_or_else(
        || {
            let author = key_part(author.as_deref().unwrap_or_default(), "anon");
            let year = date
                .as_deref()
                .and_then(crate::filename::extract_year)
                .unwrap_or_else(|| "nd".into());
            let title = key_part(&title, "untitled");
            format!("{author}{year}{title}")
        },
        str::to_owned,
    );

    let mut key = base.clone();
    let mut suffix = 2;
    loop {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM entries WHERE citekey = ? COLLATE NOCASE)",
        )
        .bind(&key)
        .fetch_one(&mut **tx)
        .await?;
        if !exists {
            return sqlx::query("UPDATE entries SET citekey = ? WHERE id = ?")
                .bind(&key)
                .bind(entry_id)
                .execute(&mut **tx)
                .await
                .map(|_| ());
        }
        let suffix_text = suffix.to_string();
        key = format!(
            "{}{}",
            &base[..base.len().min(128 - suffix_text.len())],
            suffix_text
        );
        suffix += 1;
    }
}

fn key_part(value: &str, fallback: &str) -> String {
    let plain = deunicode::deunicode(value);
    plain
        .split(|ch: char| !ch.is_ascii_alphanumeric())
        .find(|word| !word.is_empty())
        .map(|word| word[..word.len().min(48)].to_ascii_lowercase())
        .unwrap_or_else(|| fallback.to_owned())
}

pub async fn assign_for_import(
    pool: &sqlx::SqlitePool,
    entry_id: i64,
    preferred: Option<&str>,
) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    assign_citekey(&mut tx, entry_id, preferred).await?;
    tx.commit().await
}
