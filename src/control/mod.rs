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
//! | GET    | /motion | –                          | 10 Hz bot + entity transforms   |
//! | POST   | /chat   | `{"text": "!stats"}`       | runs a command as if chat sent it|
//! | POST   | /goto   | `{"x":0.0,"y":64.0,"z":0.0}`| starts a chained trip           |
//! | POST   | /dig    | `{"x":0,"y":64,"z":0}`     | walk to a block and break it    |
//! | POST   | /stop   | –                          | cancels movement and the job    |
//! | GET    | /block  | `?x=&y=&z=`                | id of one block                  |
//! | GET    | /blocks | `?x=&y=&z=&r=&kind=`       | matching blocks in a cube        |
//! | GET    | /container | `?x=&y=&z=`             | contents of a chest/barrel, read-only |
//! | GET    | /jobs   | –                          | saved jobs and which is running  |
//! | POST   | /jobs/{id}/start | –                 | run a saved job                  |
//! | POST   | /jobs/{id}/stop  | –                 | stop the running job             |
//! | GET    | /config | –                          | raw `config/jobs.json`           |
//! | POST   | /config | `{"jobs":[…]}`             | validate and save the job file   |
//!
//! `/chat` exists so development does not need a second player typing in the
//! game. `/config` is the viewer's write path: a `file://` page cannot touch
//! the disk, so the page posts the job and the bot saves it.

use std::{
    fs,
    net::SocketAddr,
    sync::RwLock,
};

use axum::{
    Json, Router,
    extract::{Path, Query, Request},
    http::{HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use azalea::{BlockPos, Client, prelude::*};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{hands, jobs, legs, sense};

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

/// Where a phone on the same network opens the viewer.
pub const DEFAULT_LAN_ADDR: &str = "0.0.0.0:6767";

/// Serve the viewer *and* the API on one origin, so a phone loads the page and
/// its buttons work without a second host or any cross-origin handling.
///
/// The page and the API share a port on purpose. A page served from elsewhere —
/// `python -m http.server`, `file://` — has to reach `127.0.0.1:8788`, which on
/// a phone is the phone. One listener, relative URLs, done.
///
/// This listener is not loopback, so it is the one place on the machine that a
/// network neighbour can reach. `MC_LAN_TOKEN` puts a shared secret in front of
/// it: the first request carries `?token=…`, that sets a cookie, and everything
/// after that — page, scripts, API — is authorised by the cookie. Unset means no
/// gate, which is what a trusted LAN wants.
pub async fn serve_lan(addr: SocketAddr) -> std::io::Result<()> {
    let token = std::env::var("MC_LAN_TOKEN")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());

    let mut app = router().fallback(static_file);
    if let Some(token) = token {
        app = app.layer(middleware::from_fn(move |request: Request, next: Next| {
            let token = token.clone();
            async move { gate(request, next, token).await }
        }));
    }

    let listener = tokio::net::TcpListener::bind(addr).await?;
    match lan_ip() {
        Some(ip) => println!("viewer on http://{ip}:{} (LAN)", addr.port()),
        None => println!("viewer on http://{addr} (LAN)"),
    }
    axum::serve(listener, app).await
}

/// The address a neighbouring device would use to reach this machine.
///
/// A connected UDP socket sends nothing; it only makes the routing table pick
/// the interface that would carry the traffic, which is the one the phone is on.
fn lan_ip() -> Option<std::net::IpAddr> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    Some(socket.local_addr().ok()?.ip())
}

/// One file from the viewer directory, with the extension as content type.
///
/// `std::fs` rather than `tokio::fs`: the jaw is the largest file here at about
/// 600 KB, which is a fraction of a millisecond off the page cache, and pulling
/// tokio's `fs` feature in would rebuild half the tree for that.
async fn static_file(uri: axum::http::Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };

    // A component that starts with a dot covers `..`, and a backslash is a
    // separator on this platform even inside a URL path.
    if path.split('/').any(|part| part.is_empty() || part.starts_with('.') || part.contains('\\'))
    {
        return not_found();
    }

    let root = std::env::var("MC_VIEWER").unwrap_or_else(|_| "viewer".to_owned());
    match fs::read(std::path::Path::new(&root).join(path)) {
        Ok(bytes) => (
            [
                (header::CONTENT_TYPE, content_type(path)),
                (header::CACHE_CONTROL, HeaderValue::from_static("no-cache")),
            ],
            bytes,
        )
            .into_response(),
        Err(_) => not_found(),
    }
}

fn not_found() -> Response {
    (
        StatusCode::NOT_FOUND,
        [(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"))],
        "no such file\n",
    )
        .into_response()
}

fn content_type(path: &str) -> HeaderValue {
    let ext = match path.rsplit_once('.') {
        Some((_, ext)) => ext.to_ascii_lowercase(),
        None => String::new(),
    };
    HeaderValue::from_static(match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "png" => "image/png",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "webmanifest" => "application/manifest+json",
        _ => "application/octet-stream",
    })
}

/// Cookie-or-token check for the LAN listener, described on [`serve_lan`].
async fn gate(request: Request, next: Next, token: String) -> Response {
    let from_query = query_param(request.uri().query(), "token").as_deref() == Some(token.as_str());
    let from_cookie = request
        .headers()
        .get(header::COOKIE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|raw| cookie_value(raw, "mc").as_deref() == Some(token.as_str()));

    if !from_query && !from_cookie {
        return (
            StatusCode::UNAUTHORIZED,
            [(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"))],
            "append ?token=… to the URL, or set MC_LAN_TOKEN= to a value you know\n",
        )
            .into_response();
    }

    let mut response = next.run(request).await;
    if from_query
        && let Ok(cookie) = HeaderValue::from_str(&format!("mc={token}; Path=/; SameSite=Lax; Max-Age=604800"))
    {
        // A week is long enough that a phone is not re-tokened every visit, and
        // the gate is about a neighbour, not a lost device.
        response.headers_mut().insert(header::SET_COOKIE, cookie);
    }
    response
}

fn query_param(query: Option<&str>, key: &str) -> Option<String> {
    query?.split('&').find_map(|pair| {
        let (name, value) = pair.split_once('=')?;
        (name == key).then(|| value.to_owned())
    })
}

fn cookie_value(raw: &str, name: &str) -> Option<String> {
    raw.split(';').find_map(|pair| {
        let (key, value) = pair.trim().split_once('=')?;
        (key == name).then(|| value.to_owned())
    })
}

pub fn router() -> Router {
    Router::new()
        .route("/state", get(state))
        .route("/motion", get(motion))
        .route("/chat", post(chat_command))
        .route("/goto", post(goto))
        .route("/dig", post(dig))
        .route("/stop", post(stop))
        .route("/block", get(block))
        .route("/blocks", get(blocks))
        .route("/container", get(container))
        .route("/jobs", get(jobs_list))
        .route("/jobs/{id}/start", post(job_start))
        .route("/jobs/{id}/stop", post(job_stop))
        .route("/config", get(config_get).post(config_put))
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

#[derive(Deserialize)]
struct ContainerQuery {
    x: f64,
    y: f64,
    z: f64,
}

/// Read the slots of a container block without moving anything.
///
/// A client can only see another inventory by opening it, so this is the one
/// API call that opens a window. It is read-only (no clicks) and refuses while
/// the bot is moving or running a job, because both use the player's menu and
/// would otherwise read the chest's slots instead.
async fn container(Query(query): Query<ContainerQuery>) -> Response {
    let Some(bot) = client() else {
        return unavailable();
    };
    if !sense::online() {
        return unavailable();
    }
    if let Some(job) = jobs::running() {
        return (
            StatusCode::CONFLICT,
            Json(json!({ "error": format!("job {job} is running") })),
        )
            .into_response();
    }
    if legs::is_busy() {
        return (
            StatusCode::CONFLICT,
            Json(json!({ "error": "bot is moving" })),
        )
            .into_response();
    }

    let pos = BlockPos::new(
        query.x.floor() as i32,
        query.y.floor() as i32,
        query.z.floor() as i32,
    );
    let id = hands::block_id(&bot, pos);
    if !is_container(&id) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": format!("{id} is not a container"), "id": id })),
        )
            .into_response();
    }
    match hands::reach_to(&bot, pos) {
        Ok(reach) if reach > 5.5 => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": format!("too far ({reach:.1} m)") })),
            )
                .into_response();
        }
        Ok(_) => {}
        Err(error) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": error })),
            )
                .into_response();
        }
    }

    match crate::hands::chest::read(&bot, pos).await {
        Ok(contents) => {
            let mut body = json!({
                "id": id,
                "x": pos.x,
                "y": pos.y,
                "z": pos.z,
            });
            if let (Value::Object(dst), Value::Object(src)) = (&mut body, contents) {
                dst.extend(src);
            }
            Json(body).into_response()
        }
        Err(error) => (StatusCode::BAD_REQUEST, Json(json!({ "error": error }))).into_response(),
    }
}

fn is_container(id: &str) -> bool {
    let id = id.trim_start_matches("minecraft:");
    matches!(
        id,
        "chest"
            | "trapped_chest"
            | "ender_chest"
            | "barrel"
            | "dispenser"
            | "dropper"
            | "hopper"
            | "furnace"
            | "blast_furnace"
            | "smoker"
            | "brewing_stand"
            | "beacon"
            | "crafter"
    ) || id.ends_with("shulker_box")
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

/// Bot and entity transforms only, published at 10 Hz between snapshots.
///
/// The body is pre-serialised by the ECS system, so this costs one string
/// clone and never touches the chunk world lock.
async fn motion() -> Response {
    (
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("application/json")),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
        crate::telemetry::motion_json(),
    )
        .into_response()
}

async fn state() -> Json<Value> {
    let Some(perception) = sense::latest() else {
        return Json(json!({
            "online": false,
            "busy": legs::is_busy(),
            "task": crate::task::snapshot(),
        }));
    };

    // Gameplay mode and instant-break are the two facts that decide whether the
    // server will accept a break at all. They are cheap component reads and
    // belong next to the position, not behind a debug command.
    let (gamemode, instant_break) = match client() {
        Some(bot) => {
            let mode = bot
                .component::<azalea::core::game_type::GameMode>()
                .map(|mode| format!("{mode:?}"))
                .unwrap_or_else(|_| "unknown".to_owned());
            let instant = bot
                .component::<azalea::entity::PlayerAbilities>()
                .map(|abilities| abilities.instant_break)
                .unwrap_or(false);
            (mode, instant)
        }
        None => ("unknown".to_owned(), false),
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

    let (slots_used, slots_total) = perception.fullness();

    Json(json!({
        "online": true,
        "busy": legs::is_busy(),
        "job": jobs::running(),
        "slots": { "used": slots_used, "total": slots_total },
        "task": crate::task::snapshot(),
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
            "gamemode": gamemode,
            "instant_break": instant_break,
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
    crate::bot::dispatch(&bot, &text, crate::bot::Source::Api).await;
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
    crate::bot::dispatch(&bot, &format!("!goto {} {} {}", goal.x, goal.y, goal.z), crate::bot::Source::Api)
        .await;

    Json(json!({ "ok": true, "goal": { "x": goal.x, "y": goal.y, "z": goal.z } })).into_response()
}

#[derive(Deserialize)]
struct DigBody {
    x: f64,
    y: f64,
    z: f64,
    /// Which hand-built breaker to use. Absent means the normal dig.
    #[serde(default)]
    mode: Option<String>,
    /// How many ticks to hold before stopping, for the hand-built modes.
    #[serde(default)]
    ticks: Option<usize>,
}

/// Walk to a block and break it.
///
/// Returns as soon as the work is queued: the bot runs on its own tick clock,
/// and a request that blocked for the length of a dig could not drive a progress
/// display. `GET /state` carries the stage the task is on.
async fn dig(Json(body): Json<DigBody>) -> Response {
    let Some(bot) = client() else {
        return unavailable();
    };
    let target = azalea::BlockPos::new(
        body.x.floor() as i32,
        body.y.floor() as i32,
        body.z.floor() as i32,
    );

    let command = match body.mode.as_deref() {
        Some(mode) => format!(
            "!digraw {} {} {} {mode} {}",
            target.x,
            target.y,
            target.z,
            body.ticks.unwrap_or(120)
        ),
        None => format!("!dig {} {} {}", target.x, target.y, target.z),
    };
    crate::bot::dispatch(&bot, &command, crate::bot::Source::Api).await;

    Json(json!({ "ok": true, "target": { "x": target.x, "y": target.y, "z": target.z } }))
        .into_response()
}

async fn stop() -> Response {
    let Some(bot) = client() else {
        return unavailable();
    };
    crate::bot::dispatch(&bot, "!stop", crate::bot::Source::Api).await;
    Json(json!({ "ok": true })).into_response()
}

/// One saved job as the viewer sees it, shaped exactly like the file it is read
/// from. The viewer edits this object and posts it back, so a key that differs
/// between the two directions silently produces an unrunnable job: `spots` was
/// written where the loader wanted `sapling_spots`.
fn job_json(job: &jobs::JobSpec) -> Value {
    json!({
        "id": job.id,
        "skill": format!("{:?}", job.skill).to_lowercase(),
        "enabled": job.enabled,
        "sapling_spots": job.sapling_spots,
        "sapling_area": job.sapling_area.map(|area| json!({
            "min": area.min,
            "max": area.max,
        })),
        "chests": {
            "necessities": job.chests.necessities,
            "dropoff": job.chests.dropoff,
        },
        "limits": {
            "max_trees": job.limits.max_trees,
            "sapling_batch": job.limits.sapling_batch,
            "deposit_at_slots": job.limits.deposit_at_slots,
        },
    })
}

async fn jobs_list() -> Json<Value> {
    match jobs::load() {
        Ok(list) => Json(json!({
            "path": jobs::JOBS_PATH,
            "running": jobs::running(),
            "jobs": list.iter().map(job_json).collect::<Vec<_>>(),
        })),
        Err(error) => Json(json!({
            "path": jobs::JOBS_PATH,
            "running": jobs::running(),
            "jobs": [],
            "error": error,
        })),
    }
}

async fn job_start(Path(id): Path<String>) -> Response {
    let Some(bot) = client() else {
        return unavailable();
    };
    match jobs::start(&bot, &id) {
        Ok(()) => Json(json!({ "ok": true, "running": id })).into_response(),
        Err(error) => {
            (StatusCode::CONFLICT, Json(json!({ "error": error }))).into_response()
        }
    }
}

async fn job_stop(Path(id): Path<String>) -> Response {
    let running = jobs::running();
    jobs::stop();
    // Cancelling the trip flag alone only takes effect between pathfinder
    // attempts; a walk already executing (or one stuck expanding a bad goal)
    // keeps the job busy until it yields. Drop the input now, like `!stop`.
    if let Some(bot) = client() {
        bot.force_stop_pathfinding();
    }
    Json(json!({ "ok": true, "stopping": running.unwrap_or(id) })).into_response()
}

async fn config_get() -> Response {
    match fs::read_to_string(jobs::JOBS_PATH) {
        Ok(text) => (
            [(header::CONTENT_TYPE, HeaderValue::from_static("application/json"))],
            text,
        )
            .into_response(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Json(json!({ "jobs": [] })).into_response()
        }
        Err(error) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": error.to_string() })),
        )
            .into_response(),
    }
}

/// Save the viewer's job file.
///
/// Validated before it is written: a job whose spots fall outside its area, or
/// with no spots at all, is a job that fails twenty minutes into a farm run, and
/// the person who drew it is still here now.
async fn config_put(body: String) -> Response {
    let parsed: jobs::JobsFile = match serde_json::from_str(&body) {
        Ok(parsed) => parsed,
        Err(error) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": format!("invalid json: {error}") })),
            )
                .into_response();
        }
    };

    let mut problems = Vec::new();
    for job in &parsed.jobs {
        problems.extend(job.validate().into_iter().map(|p| format!("{}: {p}", job.id)));
    }
    if !problems.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": problems.join("; ") })),
        )
            .into_response();
    }

    let text = match serde_json::to_string_pretty(&json!({ "jobs": parsed.jobs.iter().map(job_json).collect::<Vec<_>>() })) {
        Ok(text) => text,
        Err(error) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": error.to_string() })),
            )
                .into_response();
        }
    };

    if let Some(parent) = std::path::Path::new(jobs::JOBS_PATH).parent()
        && !parent.as_os_str().is_empty()
        && let Err(error) = fs::create_dir_all(parent)
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("create {}: {error}", parent.display()) })),
        )
            .into_response();
    }

    // Write beside the target and rename: a reader must never see half a file,
    // and the bot reloads this on every `!job`.
    let tmp = format!("{}.tmp", jobs::JOBS_PATH);
    if let Err(error) = fs::write(&tmp, &text).and_then(|()| fs::rename(&tmp, jobs::JOBS_PATH)) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("write {}: {error}", jobs::JOBS_PATH) })),
        )
            .into_response();
    }

    Json(json!({
        "ok": true,
        "path": jobs::JOBS_PATH,
        "count": parsed.jobs.len(),
    }))
    .into_response()
}
