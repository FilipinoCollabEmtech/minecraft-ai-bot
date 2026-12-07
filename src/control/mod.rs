//! Loopback control API.
//!
//! The viewer and the shell both talk to the bot over `127.0.0.1:8788`. It is
//! bound to loopback only and carries no authentication: the security boundary
//! is the machine it runs on.
//!
//! Routes:
//!
//! | method | path    | body                       | effect                          |
//! |--------|---------|----------------------------|---------------------------------|
//! | GET    | /state  | –                          | perception + busy + inventory   |
//! | POST   | /chat   | `{"text": "!stats"}`       | runs a command as if chat sent it|
//! | POST   | /goto   | `{"x":0.0,"y":64.0,"z":0.0}`| starts a chained trip           |
//! | POST   | /stop   | –                          | cancels movement                |
//!
//! `/chat` exists so development does not need a second player typing in the
//! game. The viewer's real contract (`/config`, `/jobs/...`) lands here too when
//! the job runner does.

use std::{
    net::SocketAddr,
    sync::RwLock,
};

use axum::{
    Json, Router,
    extract::{Query, Request},
    http::{HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use azalea::{BlockPos, Client};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{legs, sense};

/// The most recent client. Set on spawn; `Client` is a cheap handle, so it is
/// cloned out rather than held across awaits.
static CLIENT: RwLock<Option<Client>> = RwLock::new(None);

pub const DEFAULT_ADDR: &str = "127.0.0.1:8788";

pub fn attach(bot: Client) {
    let mut slot = CLIENT.write().unwrap_or_else(|poisoned| poisoned.into_inner());
    *slot = Some(bot);
}

fn client() -> Option<Client> {
    CLIENT
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

/// Serve until the process exits. Binding happens before this returns, so the
/// caller can treat a successful bind as "the API is up".
pub async fn serve(addr: SocketAddr) -> std::io::Result<()> {
    let listener = tokio::net::TcpListener::bind(addr).await?;
    println!("control API on http://{addr}");
    axum::serve(listener, router()).await
}

pub fn router() -> Router {
    Router::new()
        .route("/state", get(state))
        .route("/chat", post(chat_command))
        .route("/goto", post(goto))
        .route("/stop", post(stop))
        .route("/block", get(block))
        .route("/blocks", get(blocks))
        .layer(middleware::from_fn(cors))
}

#[derive(Deserialize)]
struct BlockQuery {
    x: f64,
    y: f64,
    z: f64,
}

/// Registry id of one block. `id: null` means the chunk is not loaded.
async fn block(Query(query): Query<BlockQuery>) -> Response {
    let Some(bot) = client() else {
        return unavailable();
    };
    let pos = BlockPos::new(
        query.x.floor() as i32,
        query.y.floor() as i32,
        query.z.floor() as i32,
    );
    Json(json!({
        "x": pos.x,
        "y": pos.y,
        "z": pos.z,
        "id": sense::id_at(&bot, pos),
    }))
    .into_response()
}

#[derive(Deserialize)]
struct BlocksQuery {
    x: f64,
    y: f64,
    z: f64,
    #[serde(default = "default_radius")]
    r: i32,
    /// Optional registry id filter, with or without `minecraft:`.
    kind: Option<String>,
}

fn default_radius() -> i32 {
    16
}

/// Every matching block in a cube around the given position.
///
/// This is the polling entry point: one call, no snapshot file to parse.
async fn blocks(Query(query): Query<BlocksQuery>) -> Response {
    let Some(bot) = client() else {
        return unavailable();
    };
    let center = BlockPos::new(
        query.x.floor() as i32,
        query.y.floor() as i32,
        query.z.floor() as i32,
    );

    match sense::around(&bot, center, query.r, query.kind.as_deref()) {
        Ok(found) => {
            let mut counts: Vec<(&str, usize)> = Vec::new();
            for block in &found {
                match counts.iter_mut().find(|(id, _)| *id == block.short()) {
                    Some((_, count)) => *count += 1,
                    None => counts.push((block.short(), 1)),
                }
            }
            counts.sort_by(|a, b| b.1.cmp(&a.1));

            let list: Vec<Value> = found
                .iter()
                .map(|block| {
                    json!({
                        "x": block.pos.x,
                        "y": block.pos.y,
                        "z": block.pos.z,
                        "id": block.id,
                    })
                })
                .collect();

            Json(json!({
                "center": { "x": center.x, "y": center.y, "z": center.z },
                "radius": query.r,
                "count": found.len(),
                "kinds": counts.iter().map(|(id, count)| json!({ "id": id, "count": count })).collect::<Vec<_>>(),
                "blocks": list,
            }))
            .into_response()
        }
        Err(error) => (StatusCode::BAD_REQUEST, Json(json!({ "error": error }))).into_response(),
    }
}

/// `file://` pages send `Origin: null`, so the viewer needs a wildcard. There
/// is nothing to steal here: the API only moves our own bot.
async fn cors(request: Request, next: Next) -> Response {
    let preflight = request.method() == Method::OPTIONS;
    let mut response = if preflight {
        StatusCode::NO_CONTENT.into_response()
    } else {
        next.run(request).await
    };

    let headers = response.headers_mut();
    headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, OPTIONS"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("content-type"),
    );
    response
}

fn unavailable() -> Response {
    (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "error": "not in game" }))).into_response()
}

async fn state() -> Json<Value> {
    let Some(perception) = sense::latest() else {
        return Json(json!({ "online": false, "busy": legs::is_busy() }));
    };

    let inventory: Vec<Value> = perception
        .slots
        .iter()
        .map(|slot| {
            json!({
                "slot": slot.index,
                "hotbar": perception.hotbar_index(slot.index),
                "item": slot.kind.to_str(),
                "count": slot.count,
            })
        })
        .collect();

    let nearby: Vec<Value> = perception
        .nearby
        .iter()
        .map(|entity| {
            json!({
                "kind": entity.kind.to_str(),
                "distance": entity.distance,
                "health": entity.health,
            })
        })
        .collect();

    Json(json!({
        "online": true,
        "busy": legs::is_busy(),
        "sense": {
            "hz": sense::rate_hz(),
            "seq": perception.seq,
            "age_ms": perception.sampled_at.elapsed().as_millis() as u64,
        },
        "bot": {
            "x": perception.position.x,
            "y": perception.position.y,
            "z": perception.position.z,
            "yaw": perception.yaw,
            "pitch": perception.pitch,
            "health": perception.health,
            "food": perception.food,
            "saturation": perception.saturation,
            "on_ground": perception.on_ground,
            "fall_distance": perception.fall_distance,
            "selected_hotbar": perception.selected_hotbar,
        },
        "inventory": inventory,
        "nearby": nearby,
    }))
}

#[derive(Deserialize)]
struct ChatBody {
    text: String,
}

async fn chat_command(Json(body): Json<ChatBody>) -> Response {
    let Some(bot) = client() else {
        return unavailable();
    };
    let text = body.text.trim().to_owned();
    if text.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "empty text" }))).into_response();
    }
    crate::bot::dispatch(&bot, &text).await;
    Json(json!({ "ok": true, "text": text })).into_response()
}

#[derive(Deserialize)]
struct GotoBody {
    x: f64,
    y: f64,
    z: f64,
}

async fn goto(Json(body): Json<GotoBody>) -> Response {
    let Some(bot) = client() else {
        return unavailable();
    };
    let goal = azalea::BlockPos::new(
        body.x.floor() as i32,
        body.y.floor() as i32,
        body.z.floor() as i32,
    );

    // One code path with chat: the command router owns starting, reporting and
    // cancelling trips.
    crate::bot::dispatch(&bot, &format!("!goto {} {} {}", goal.x, goal.y, goal.z)).await;

    Json(json!({ "ok": true, "goal": { "x": goal.x, "y": goal.y, "z": goal.z } })).into_response()
}

async fn stop() -> Response {
    let Some(bot) = client() else {
        return unavailable();
    };
    crate::bot::dispatch(&bot, "!stop").await;
    Json(json!({ "ok": true })).into_response()
}
