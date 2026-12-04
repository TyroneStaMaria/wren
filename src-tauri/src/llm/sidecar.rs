use serde::Serialize;
use tauri::Manager;

use super::provider::LlmError;

/// Input accepted by the ChatGPT Responses endpoint.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StreamRequest {
    pub model: String,
    pub input: Vec<StreamMessage>,
    pub reasoning_effort: Option<ReasoningEffort>,
    pub include_reasoning: bool,
}

#[derive(Clone, Serialize)]
#[serde(tag = "role", content = "content", rename_all = "lowercase")]
pub(crate) enum StreamMessage {
    Developer(String),
    User(String),
    #[serde(rename = "user")]
    UserParts(Vec<InputPart>),
    Assistant(String),
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum InputPart {
    InputText {
        text: String,
    },
    InputImage {
        image_url: String,
        detail: ImageDetail,
    },
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ImageDetail {
    Auto,
    Low,
    High,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ReasoningEffort {
    None,
    Minimal,
    Low,
    Medium,
    High,
    Xhigh,
}

pub(crate) enum StreamEvent {
    Text(String),
    Reasoning(String),
}

/// Stream text and optional reasoning summaries. The return value contains the full
/// response text. Dropping this future cancels the request.
pub(crate) async fn stream_chatgpt(
    app: &tauri::AppHandle,
    request: StreamRequest,
    on_event: impl FnMut(StreamEvent) + Send,
) -> Result<String, LlmError> {
    app.state::<ChatGptSidecar>()
        .stream(request, on_event)
        .await
}

use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use reqwest::{Client, RequestBuilder, Response};
use serde::{Deserialize, de::DeserializeOwned};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

use super::provider::{CompletionRequest, CompletionResponse, LlmProvider, MessageRole, ModelInfo};

pub(crate) const PROVIDER_NAME: &str = "chatgpt";

pub(crate) async fn selected_model(db: &sqlx::SqlitePool) -> Result<String, LlmError> {
    crate::commands::settings::get_setting_value(db, "chatgpt_model")
        .await
        .filter(|model| !model.trim().is_empty())
        .ok_or_else(|| LlmError::AuthError("Select a ChatGPT model in Settings.".into()))
}

struct Process {
    child: Child,
    port: u16,
    secret: String,
}

#[derive(Default)]
enum Lifecycle {
    #[default]
    Idle,
    Running(Process),
    Stopped,
}

pub(crate) struct ChatGptSidecar {
    client: Client,
    script: PathBuf,
    node: PathBuf,
    storage: PathBuf,
    lifecycle: Mutex<Lifecycle>,
}

#[derive(Deserialize)]
struct SidecarError {
    code: String,
    message: String,
    status: Option<u16>,
}

impl From<SidecarError> for LlmError {
    fn from(error: SidecarError) -> Self {
        match (error.code.as_str(), error.status) {
            ("cancelled", _) => Self::Cancelled,
            ("sign_in_required" | "sharing_not_enabled", _) | (_, Some(401 | 403)) => {
                Self::AuthError(error.message)
            }
            // Account sharing limits require action in ChatGPT. Avoid automatic retries.
            ("subscription_sharing_usage_limit_exceeded", _) => Self::ApiError(error.message),
            (_, Some(429)) => Self::RateLimited(error.message),
            ("network_error" | "stream_interrupted", _) => Self::NetworkError(error.message),
            _ => Self::ApiError(error.message),
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SessionStatus {
    Disconnected,
    Connecting,
    Connected,
    ReauthRequired,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct SessionIdentity {
    name: Option<String>,
    email: Option<String>,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct SessionError {
    message: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Session {
    pub status: SessionStatus,
    pub sharing: bool,
    identity: Option<SessionIdentity>,
    error: Option<SessionError>,
    can_open_browser: bool,
}

impl Session {
    pub(crate) fn can_use_plan(&self) -> bool {
        matches!(self.status, SessionStatus::Connected) && self.sharing
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    slug: String,
    display_name: String,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum StreamFrame {
    Text { delta: String },
    Reasoning { delta: String },
    Done,
    Error(SidecarError),
}

fn unavailable() -> LlmError {
    LlmError::NetworkError("The ChatGPT connection service is unavailable. Try again.".into())
}

fn invalid_stream() -> LlmError {
    LlmError::ParseError("The ChatGPT connection returned invalid stream data.".into())
}

impl ChatGptSidecar {
    pub(crate) fn new(app: &tauri::AppHandle) -> anyhow::Result<Self> {
        let dev = tauri::is_dev();
        let payload = if dev {
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../services/chatgpt-sidecar/dist")
        } else {
            app.path().resource_dir()?.join("chatgpt-sidecar")
        };
        Ok(Self {
            client: Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(3))
                .timeout(Duration::from_secs(200))
                .build()?,
            script: payload.join("main.cjs"),
            node: if dev {
                PathBuf::from("node")
            } else {
                payload.join("node")
            },
            storage: app.path().app_data_dir()?.join("chatgpt"),
            lifecycle: Mutex::new(Lifecycle::Idle),
        })
    }

    async fn start(&self) -> Result<Process, LlmError> {
        let secret = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let mut child = Command::new(&self.node)
            .arg(&self.script)
            .arg(&self.storage)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove("NAPI_RS_NATIVE_LIBRARY_PATH")
            .env_remove("OPENAI_CUSTOM_HEADERS")
            .env("WREN_SIDECAR_SECRET", &secret)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| unavailable())?;

        let stdout = child.stdout.take().ok_or_else(unavailable)?;
        let mut line = String::new();
        tokio::time::timeout(
            Duration::from_secs(10),
            BufReader::new(stdout).read_line(&mut line),
        )
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())?;
        let port = line
            .trim()
            .parse::<u16>()
            .ok()
            .filter(|port| *port != 0)
            .ok_or_else(unavailable)?;
        Ok(Process {
            child,
            port,
            secret,
        })
    }

    async fn request(
        &self,
        method: reqwest::Method,
        path: &'static str,
    ) -> Result<RequestBuilder, LlmError> {
        let mut lifecycle = self.lifecycle.lock().await;
        let needs_start = match &mut *lifecycle {
            Lifecycle::Stopped => return Err(LlmError::Cancelled),
            Lifecycle::Running(process) => process
                .child
                .try_wait()
                .map_err(|_| unavailable())?
                .is_some(),
            Lifecycle::Idle => true,
        };
        if needs_start {
            *lifecycle = Lifecycle::Running(self.start().await?);
        }
        let Lifecycle::Running(process) = &*lifecycle else {
            return Err(unavailable());
        };
        Ok(self
            .client
            .request(method, format!("http://127.0.0.1:{}{path}", process.port))
            .bearer_auth(&process.secret))
    }

    pub(crate) async fn stop(&self) {
        let mut lifecycle = self.lifecycle.lock().await;
        if let Lifecycle::Running(mut process) =
            std::mem::replace(&mut *lifecycle, Lifecycle::Stopped)
        {
            drop(process.child.stdin.take());
            if tokio::time::timeout(Duration::from_secs(2), process.child.wait())
                .await
                .is_err()
            {
                let _ = process.child.kill().await;
            }
        }
    }

    async fn response(request: RequestBuilder) -> Result<Response, LlmError> {
        let response = request.send().await.map_err(|_| unavailable())?;
        if response.status().is_success() {
            Ok(response)
        } else {
            Err(response
                .json::<SidecarError>()
                .await
                .map(LlmError::from)
                .unwrap_or_else(|_| unavailable()))
        }
    }

    async fn get<T: DeserializeOwned>(&self, path: &'static str) -> Result<T, LlmError> {
        Self::response(self.request(reqwest::Method::GET, path).await?)
            .await?
            .json()
            .await
            .map_err(|_| LlmError::ParseError("Invalid ChatGPT connection data.".into()))
    }

    pub(crate) async fn session(&self) -> Result<Session, LlmError> {
        self.get("/session").await
    }

    pub(crate) async fn action(
        &self,
        path: &'static str,
        payload: Option<serde_json::Value>,
    ) -> Result<(), LlmError> {
        let mut request = self.request(reqwest::Method::POST, path).await?;
        if let Some(payload) = payload {
            request = request.json(&payload);
        }
        Self::response(request.timeout(Duration::from_secs(40))).await?;
        Ok(())
    }

    pub(crate) async fn list_models(&self) -> Result<Vec<ModelInfo>, LlmError> {
        Ok(self
            .get::<Vec<Model>>("/models")
            .await?
            .into_iter()
            .map(|model| ModelInfo {
                id: model.slug,
                name: model.display_name,
                model_type: None,
            })
            .collect())
    }

    async fn stream(
        &self,
        request: StreamRequest,
        mut on_event: impl FnMut(StreamEvent) + Send,
    ) -> Result<String, LlmError> {
        let mut response = Self::response(
            self.request(reqwest::Method::POST, "/responses/stream")
                .await?
                .json(&request),
        )
        .await?;
        if response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            != Some("text/event-stream")
        {
            return Err(invalid_stream());
        }

        let mut pending = Vec::new();
        let mut text = String::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
            for line in chunk.split_inclusive(|byte| *byte == b'\n') {
                pending.extend_from_slice(line);
                if pending.len() > 1024 * 1024 {
                    return Err(invalid_stream());
                }
                if pending.last() != Some(&b'\n') {
                    continue;
                }
                let complete = pending.strip_suffix(b"\n").unwrap_or_default();
                if let Some(data) = complete.strip_prefix(b"data: ") {
                    match serde_json::from_slice::<StreamFrame>(data)
                        .map_err(|_| invalid_stream())?
                    {
                        StreamFrame::Text { delta } => {
                            if text.len() + delta.len() > 16 * 1024 * 1024 {
                                return Err(invalid_stream());
                            }
                            text.push_str(&delta);
                            on_event(StreamEvent::Text(delta));
                        }
                        StreamFrame::Reasoning { delta } => on_event(StreamEvent::Reasoning(delta)),
                        StreamFrame::Done => return Ok(text),
                        StreamFrame::Error(error) => return Err(error.into()),
                    }
                } else if !complete.is_empty() {
                    return Err(invalid_stream());
                }
                pending.clear();
            }
        }
        Err(LlmError::NetworkError(
            "The ChatGPT response ended before it finished.".into(),
        ))
    }
}

pub(crate) struct ChatGptSidecarProvider<'a>(pub(crate) &'a ChatGptSidecar);

#[async_trait::async_trait]
impl LlmProvider for ChatGptSidecarProvider<'_> {
    async fn complete(&self, request: CompletionRequest) -> Result<CompletionResponse, LlmError> {
        let mut input = Vec::new();
        if request.json_mode {
            input.push(StreamMessage::Developer(
                "Return a valid JSON value without Markdown fences.".into(),
            ));
        }
        let mut prompt_bytes = 0usize;
        for message in request.messages {
            prompt_bytes += message.content.len();
            input.push(match message.role {
                MessageRole::System => StreamMessage::Developer(message.content),
                MessageRole::User => StreamMessage::User(message.content),
                MessageRole::Assistant => StreamMessage::Assistant(message.content),
                MessageRole::Tool => return Err(LlmError::ToolsNotSupported),
            });
        }
        let text = self
            .0
            .stream(
                StreamRequest {
                    model: request.model,
                    input,
                    reasoning_effort: None,
                    include_reasoning: false,
                },
                |_| {},
            )
            .await?;
        // The vendored client exposes text and deltas. Use estimates for the pipeline budget.
        let prompt_tokens = prompt_bytes.div_ceil(4) as u32;
        let completion_tokens = text.len().div_ceil(4) as u32;
        Ok(CompletionResponse {
            content: Some(text),
            tool_calls: Vec::new(),
            prompt_tokens,
            completion_tokens,
            total_tokens: prompt_tokens + completion_tokens,
        })
    }

    async fn complete_with_tools(
        &self,
        request: CompletionRequest,
    ) -> Result<CompletionResponse, LlmError> {
        if request.tools.is_empty() {
            self.complete(request).await
        } else {
            Err(LlmError::ToolsNotSupported)
        }
    }

    async fn list_models(&self) -> Result<Vec<ModelInfo>, LlmError> {
        self.0.list_models().await
    }

    fn name(&self) -> &str {
        PROVIDER_NAME
    }
}
