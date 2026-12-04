pub(crate) mod actions;
pub(crate) mod companion_context;
mod store;

pub(crate) use store::{Message, Role, Scope, Turn, history, initialize, save_turn};

use serde::{Deserialize, Serialize};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Passage {
    pub text: String,
    pub page: u32,
    pub annotation_key: Option<String>,
    pub attachment_id: Option<i64>,
    #[serde(default, skip_serializing)]
    pub image_url: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Source {
    pub label: String,
    pub title: String,
    pub target: Target,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Target {
    Paper {
        entry_id: i64,
        attachment_id: Option<i64>,
        page: Option<u32>,
        annotation_key: Option<String>,
    },
    Question {
        project_id: i64,
        question_id: i64,
        text: String,
    },
    Excerpt {
        text: String,
    },
}

#[cfg(test)]
mod tests;
