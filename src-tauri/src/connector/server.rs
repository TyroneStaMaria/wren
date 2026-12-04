use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::StatusCode;
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::routing::{get, post};
use axum::Router;
use std::sync::Arc;
use tokio::net::TcpListener;

use super::api_handlers;
use super::capture;
use super::handlers;
use super::ConnectorState;

pub async fn start_server(
    state: Arc<ConnectorState>,
    listener: TcpListener,
    mut shutdown_rx: tokio::sync::watch::Receiver<bool>,
) -> anyhow::Result<()> {
    let app = Router::new()
        .route("/connector/ping", get(handlers::ping).post(handlers::ping))
        .route("/connector/saveItems", post(handlers::save_items))
        .route("/connector/saveSnapshot", post(handlers::save_snapshot))
        .route("/connector/saveSingleFile", post(handlers::save_single_file))
        .route("/connector/getSelectedCollection", post(handlers::get_selected_collection))
        .route("/connector/saveAttachment", post(handlers::save_attachment))
        .route("/connector/hasAttachmentResolvers", post(handlers::has_attachment_resolvers))
        .route("/connector/sessionProgress", post(handlers::session_progress))
        .route("/connector/updateSession", post(handlers::update_session))
        .route("/connector/delaySync", post(handlers::delay_sync))
        .route("/connector/collections", get(handlers::get_collections))
        // REST API endpoints
        .route("/api/items", get(api_handlers::list_items))
        .route("/api/items/{key}/cite", get(api_handlers::get_item_cite))
        .route("/api/items/{key}/bibtex", get(api_handlers::get_item_bibtex))
        .route("/api/items/{key}/json", get(api_handlers::get_item_json))
        .route("/api/items/{key}/attachments", get(api_handlers::get_item_attachments))
        .route("/api/items/{key}/notes", post(api_handlers::add_item_note))
        .route("/api/search", get(api_handlers::search_items))
        .route("/api/collections", get(api_handlers::list_collections))
        .route("/api/collections/{id}/items", get(api_handlers::list_collection_items))
        .route("/api/tags/{name}/items", get(api_handlers::list_tag_items))
        .route(
            "/api/v1/captures",
            post(capture::save).layer(DefaultBodyLimit::max(64 * 1024)),
        )
        .route("/api/v1/captures/pdf", post(capture::save_pdf))
        .route(
            "/api/v1/captures/pdf-file",
            post(capture::save_pdf_file).layer(DefaultBodyLimit::max(64 * 1024)),
        )
        .route(
            "/api/v1/parse-pdf",
            post(capture::parse_pdf).layer(DefaultBodyLimit::max(100 * 1024 * 1024)),
        )
        .route(
            "/api/v1/parse-pdf-file",
            post(capture::parse_pdf_file).layer(DefaultBodyLimit::max(4 * 1024)),
        )
        .route(
            "/api/v1/resolve-metadata",
            post(capture::resolve_metadata).layer(DefaultBodyLimit::max(8 * 1024)),
        )
        .route(
            "/api/v1/resolve-doi",
            post(capture::resolve_doi).layer(DefaultBodyLimit::max(4 * 1024)),
        )
        .layer(DefaultBodyLimit::max(500 * 1024 * 1024)) // 500MB max upload
        .route_layer(middleware::from_fn_with_state(state.clone(), require_token))
        .with_state(state);

    tracing::info!("Connector server listening on {}", listener.local_addr()?);

    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            while !*shutdown_rx.borrow() {
                if shutdown_rx.changed().await.is_err() {
                    break;
                }
            }
        })
        .await?;

    tracing::info!("Connector server shut down");
    Ok(())
}

async fn require_token(
    State(state): State<Arc<ConnectorState>>,
    request: Request,
    next: Next,
) -> Result<Response, StatusCode> {
    let expected = state.token.as_bytes();
    let supplied = request
        .headers()
        .get("x-wren-token")
        .ok_or(StatusCode::UNAUTHORIZED)?
        .as_bytes();
    if expected.len() != supplied.len()
        || expected
            .iter()
            .zip(supplied)
            .fold(0, |difference, (left, right)| difference | (left ^ right))
            != 0
    {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(next.run(request).await)
}
