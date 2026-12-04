pub mod api_handlers;
pub mod capture;
pub mod handlers;
pub mod models;
pub mod server;

use sqlx::SqlitePool;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::{watch, Mutex, RwLock};
use tokio::task::JoinHandle;

use crate::jobs::queue::JobQueue;
use crate::search::SearchIndex;

/// Shared state for the connector HTTP server
pub struct ConnectorState {
    pub db: SqlitePool,
    pub library_path: Arc<RwLock<PathBuf>>,
    pub search_index: Arc<SearchIndex>,
    pub job_queue: Arc<JobQueue>,
    pub app_handle: tauri::AppHandle,
    pub token: Arc<str>,
    /// Maps sessionID → list of entry IDs saved in that session
    pub sessions: Mutex<HashMap<String, Vec<i64>>>,
}

/// Manages the lifecycle of the connector HTTP server
pub struct ConnectorServer {
    shutdown_tx: watch::Sender<bool>,
    handle: JoinHandle<()>,
    pub port: u16,
    pub token: Arc<str>,
}

impl ConnectorServer {
    /// Start the connector server on the given port
    pub async fn start(
        port: u16,
        db: SqlitePool,
        library_path: Arc<RwLock<PathBuf>>,
        search_index: Arc<SearchIndex>,
        job_queue: Arc<JobQueue>,
        app_handle: tauri::AppHandle,
    ) -> anyhow::Result<Self> {
        let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await?;
        let port = listener.local_addr()?.port();
        let token = load_or_create_token(&db).await?;
        let (shutdown_tx, shutdown_rx) = watch::channel(false);

        let state = Arc::new(ConnectorState {
            db,
            library_path,
            search_index,
            job_queue,
            app_handle,
            token: Arc::clone(&token),
            sessions: Mutex::new(HashMap::new()),
        });

        let handle = tokio::spawn(async move {
            if let Err(e) = server::start_server(state, listener, shutdown_rx).await {
                tracing::error!("Connector server error: {}", e);
            }
        });

        Ok(Self {
            shutdown_tx,
            handle,
            port,
            token,
        })
    }

    /// Stop the connector server gracefully
    pub async fn stop(self) {
        let _ = self.shutdown_tx.send(true);
        let _ = self.handle.await;
        tracing::info!("Connector server stopped");
    }
}

async fn load_or_create_token(db: &SqlitePool) -> Result<Arc<str>, sqlx::Error> {
    sqlx::query(
        "INSERT INTO settings (key, value, value_type)
         VALUES ('connector_token', ?, 'string')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value
         WHERE trim(settings.value) = ''",
    )
    .bind(uuid::Uuid::new_v4().simple().to_string())
    .execute(db)
    .await?;

    let token: String =
        sqlx::query_scalar("SELECT value FROM settings WHERE key = 'connector_token'")
            .fetch_one(db)
            .await?;
    Ok(Arc::from(token))
}
