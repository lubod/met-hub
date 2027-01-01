use axum::Json;
use axum::response::{IntoResponse, Response};
use http::StatusCode;
use serde_json::json;

/// An error for the client. Everything unexpected is logged and answered without details.
#[derive(Debug)]
pub enum AppError {
    App(u16, String),
    Body(u16),
    Internal(anyhow::Error),
}

pub type AppResult<T> = Result<T, AppError>;

pub fn fail<T>(code: u16, msg: impl Into<String>) -> AppResult<T> {
    Err(AppError::App(code, msg.into()))
}

impl<E: Into<anyhow::Error>> From<E> for AppError {
    fn from(e: E) -> Self {
        Self::Internal(e.into())
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (code, msg) = match self {
            Self::App(code, msg) => {
                tracing::info!("{code} {msg}");
                (code, msg)
            }
            Self::Body(code) => (code, "Internal Server Error".into()),
            Self::Internal(e) => {
                tracing::error!("{e:#}");
                (500, "Internal Server Error".into())
            }
        };
        (StatusCode::from_u16(code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR), Json(json!({ "code": code, "msg": msg }))).into_response()
    }
}

/// The five-character code of a PostgreSQL error.
pub fn pg_code(e: &sqlx::Error) -> Option<String> {
    e.as_database_error().and_then(|d| d.code()).map(|c| c.into_owned())
}

/// The table does not exist or is an old one without the column.
pub fn is_missing_table(e: &sqlx::Error) -> bool {
    matches!(pg_code(e).as_deref(), Some("42P01" | "42703"))
}
