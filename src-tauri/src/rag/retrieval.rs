use std::path::Path;

use super::embeddings;
use super::store::{SearchResult, VectorStore};
use crate::search::{SearchIndex, searcher::FullSearchResult};

pub(crate) enum LibrarySearch {
    Semantic(Vec<SearchResult>),
    FullText {
        reason: &'static str,
        results: Vec<FullSearchResult>,
    },
}

pub(crate) async fn search_library(
    library: &Path,
    search_index: &SearchIndex,
    query: &str,
    limit: usize,
) -> Result<LibrarySearch, String> {
    if query.trim().is_empty() || limit == 0 {
        return Ok(LibrarySearch::Semantic(Vec::new()));
    }

    let reason = match search_documents(library, query, limit).await {
        Ok(results) if !results.is_empty() => return Ok(LibrarySearch::Semantic(results)),
        Ok(_) => "The semantic index has no results.",
        Err(error) => {
            tracing::warn!(%error, "Local semantic search unavailable");
            "Semantic search is unavailable."
        }
    };
    let results = search_index
        .search(query, limit, 0)
        .map_err(|error| error.to_string())?;
    Ok(LibrarySearch::FullText { reason, results })
}

async fn search_documents(
    library: &Path,
    query: &str,
    limit: usize,
) -> Result<Vec<SearchResult>, String> {
    let path = embeddings::index_path(library);
    if !path.is_dir() {
        return Ok(Vec::new());
    }
    let store = VectorStore::new(&path, embeddings::DIMENSION).await?;
    let embedding = embeddings::embed_query(query).await?;
    let mut results = store.search(&embedding, limit, None).await?;
    results.retain(|result| result.level == 0);
    Ok(results)
}
