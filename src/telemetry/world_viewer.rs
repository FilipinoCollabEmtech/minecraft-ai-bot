//! Exports the chunks currently loaded by the bot so the standalone
//! World Viewer can render them.
//!
//! The scan is 211k block reads per snapshot (5×5 chunks × 33 layers × 256),
//! so it runs on its own thread rather than inside the `GameTick` schedule. It
//! used to run there: a few hundred milliseconds of scanning every two seconds
//! put the client more than ten ticks behind the server, which shows up as
//! lagged pathfinder channels, skipped ticks and dropped connections. The ECS
//! system now only snapshots a handful of components and hands off.
//!
//! A second, much cheaper system publishes a 10 Hz transform feed for the
//! viewer. It reads only `Position`/`LookDirection` — no chunk lock and no
//! block scan — so the bot and mobs move smoothly while the terrain still
//! rebuilds once per snapshot.

use std::{
    collections::HashMap,
    fmt::Write as _,
    fs,
    sync::{
        Arc, LazyLock,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use azalea::{
    app::{App, Plugin},
    block::BlockState,
    core::{
        position::{ChunkBlockPos, ChunkPos},
        tick::GameTick,
    },
    ecs::{self as bevy_ecs, prelude::*},
    entity::metadata::{Health, ItemItem},
    entity::{EntityKindComponent, LocalEntity, LookDirection, Position},
    local_player::Hunger,
    physics::PhysicsSystems,
    player::GameProfileComponent,
    world::{Chunk, WorldName, Worlds},
};
use parking_lot::{Mutex, RwLock};
use serde_json::{Value, json};

const OUTPUT_PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/viewer/world_state.js");
const TICKS_PER_SNAPSHOT: u32 = 40; // 2 seconds at 20 TPS
const CHUNK_RADIUS: i32 = 2; // 5x5 chunks around the bot
const BELOW_BOT: i32 = 8;
const ABOVE_BOT: i32 = 24;
const MAX_PALETTE: usize = 36 * 36;
/// Other entities are exported so the viewer can draw players and mobs. The
/// radius is wider than the chunk scan on purpose: a player walking up from
/// beyond the rendered chunks still shows as a marker.
const ENTITY_RADIUS: f64 = 64.0;
const MAX_ENTITIES: usize = 96;

/// Position feed cadence. The snapshot walks 211k blocks; this one only formats
/// a hundred transforms, so 10 Hz is cheap. A wall-clock gate rather than a
/// tick count keeps it at 10 Hz even if the client is ticked faster.
const MOTION_INTERVAL: Duration = Duration::from_millis(100);

/// One export at a time. Without this a slow scan would queue another thread
/// every two seconds.
static EXPORTING: AtomicBool = AtomicBool::new(false);

/// Latest motion frame, already serialised so the HTTP handler does no work
/// beyond a clone. Empty until the bot is in a world.
static MOTION: LazyLock<Mutex<String>> =
    LazyLock::new(|| Mutex::new(String::from(r#"{"t":0,"bot":null,"e":[]}"#)));

/// The current motion frame, for `GET /motion`.
pub fn motion_json() -> String {
    MOTION.lock().clone()
}

#[derive(Resource, Default)]
struct ViewerTick(u32);

/// Wall-clock gate for [`export_motion`], see [`MOTION_INTERVAL`].
#[derive(Resource)]
struct MotionClock(Instant);

impl Default for MotionClock {
    fn default() -> Self {
        Self(Instant::now())
    }
}

pub struct WorldViewerPlugin;

impl Plugin for WorldViewerPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<ViewerTick>()
            .init_resource::<MotionClock>()
            .add_systems(GameTick, export_world.after(PhysicsSystems))
            .add_systems(GameTick, export_motion.after(PhysicsSystems));
    }
}

fn export_world(
    worlds: Res<Worlds>,
    mut tick: ResMut<ViewerTick>,
    players: Query<
        (
            &WorldName,
            &Position,
            Option<&LookDirection>,
            Option<&Health>,
            Option<&Hunger>,
            Option<&GameProfileComponent>,
        ),
        With<LocalEntity>,
    >,
    others: Query<
        (
            Entity,
            &EntityKindComponent,
            &Position,
            Option<&GameProfileComponent>,
            Option<&Health>,
            Option<&LookDirection>,
            Option<&ItemItem>,
        ),
        Without<LocalEntity>,
    >,
) {
    tick.0 += 1;
    if !tick.0.is_multiple_of(TICKS_PER_SNAPSHOT) {
        return;
    }

    let Ok((world_name, position, look, health, hunger, profile)) = players.single() else {
        return;
    };
    let Some(world) = worlds.get(world_name) else {
        return;
    };

    if EXPORTING.swap(true, Ordering::SeqCst) {
        return;
    }

    let updated_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);

    let frame = Frame {
        world: world_name.0.to_string(),
        center: ChunkPos::from(position),
        x: position.x,
        y: position.y,
        z: position.z,
        yaw: look.map(|look| look.y_rot()).unwrap_or(0.0),
        pitch: look.map(|look| look.x_rot()).unwrap_or(0.0),
        name: profile
            .map(|profile| profile.0.name.clone())
            .unwrap_or_else(|| "JaxBot".to_owned()),
        health: health.map(|health| health.0 as u32).unwrap_or(20),
        food: hunger.map(|hunger| hunger.food).unwrap_or(20),
        updated_ms,
    };

    let mut entities: Vec<EntityFrame> = others
        .iter()
        .filter_map(
            |(entity, kind, entity_position, profile, health, look, carried)| {
                let distance =
                    (entity_position.x - position.x).hypot(entity_position.z - position.z);
                if distance > ENTITY_RADIUS {
                    return None;
                }
                // Dropped items are all the same entity kind, so the viewer needs
                // the stack to tell a log from an axe. `ItemItem` carries it; a
                // stack can be empty while the entity is still in flight.
                let item = carried
                    .filter(|item| item.0.is_present())
                    .map(|item| item.0.kind().to_str());
                Some(EntityFrame {
                    id: entity.index_u32(),
                    kind: kind.0.to_str(),
                    name: profile.map(|profile| profile.0.name.clone()),
                    item,
                    x: entity_position.x,
                    y: entity_position.y,
                    z: entity_position.z,
                    yaw: look.map(|look| look.y_rot()).unwrap_or(0.0),
                    health: health.map(|health| health.0),
                    distance,
                })
            },
        )
        .collect();
    entities.sort_by(|a, b| a.distance.total_cmp(&b.distance));
    entities.truncate(MAX_ENTITIES);

    // Hold the world lock only long enough to clone the chunk handles. The scan
    // itself runs without it: keeping the world read for the whole 211k-block
    // walk starves the packet thread, pushes `GameTick` more than ten ticks
    // behind, and that lag is what makes the server refuse a break the client
    // already thinks it finished.
    let (min_y, y_min, y_max, chunks) = {
        let world = world.read();
        let min_y = world.chunks.min_y();
        let world_top = min_y + world.chunks.height() as i32 - 1;
        let bot_y = frame.y.floor() as i32;
        let y_min = (bot_y - BELOW_BOT).max(min_y);
        let y_max = (bot_y + ABOVE_BOT).min(world_top);

        let mut chunks = Vec::new();
        for dz in -CHUNK_RADIUS..=CHUNK_RADIUS {
            for dx in -CHUNK_RADIUS..=CHUNK_RADIUS {
                let chunk_pos = ChunkPos::new(frame.center.x + dx, frame.center.z + dz);
                if let Some(chunk) = world.chunks.get(&chunk_pos) {
                    chunks.push((chunk_pos, chunk));
                }
            }
        }
        (min_y, y_min, y_max, chunks)
    };

    std::thread::spawn(move || {
        let _guard = ExportGuard;
        let snapshot = build_snapshot(&chunks, min_y, y_min, y_max, &frame, &entities);
        write_snapshot(&snapshot.to_string());
    });
}

/// Publishes the transform-only frame the viewer polls at 10 Hz.
///
/// Deliberately does not touch `Worlds`: the 2 s snapshot holds the chunk lock
/// only long enough to clone handles because the scan starves the packet
/// thread, and this system must never repeat that mistake. A query over loaded
/// entities and a hundred `f64`s is microseconds of work.
fn export_motion(
    mut clock: ResMut<MotionClock>,
    players: Query<(&Position, Option<&LookDirection>), With<LocalEntity>>,
    others: Query<(Entity, &Position, Option<&LookDirection>), Without<LocalEntity>>,
) {
    if clock.0.elapsed() < MOTION_INTERVAL {
        return;
    }
    clock.0 = Instant::now();

    let Ok((position, look)) = players.single() else {
        return;
    };

    // Same radius and cap as the snapshot, so an id in the feed always has a
    // marker in the viewer. Sorting keeps the truncation stable.
    let mut nearby: Vec<(f64, u32, f64, f64, f64, f32)> = others
        .iter()
        .filter_map(|(entity, at, at_look)| {
            let distance = (at.x - position.x).hypot(at.z - position.z);
            (distance <= ENTITY_RADIUS).then_some((
                distance,
                entity.index_u32(),
                at.x,
                at.y,
                at.z,
                at_look.map(|look| look.y_rot()).unwrap_or(0.0),
            ))
        })
        .collect();
    nearby.sort_by(|a, b| a.0.total_cmp(&b.0));
    nearby.truncate(MAX_ENTITIES);

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);

    let mut out = String::with_capacity(128 + nearby.len() * 40);
    let _ = write!(
        out,
        r#"{{"t":{now},"bot":{{"x":{:.3},"y":{:.3},"z":{:.3},"yaw":{:.2},"pitch":{:.2}}},"e":["#,
        position.x,
        position.y,
        position.z,
        look.map(|look| look.y_rot()).unwrap_or(0.0),
        look.map(|look| look.x_rot()).unwrap_or(0.0),
    );
    for (index, (_, id, x, y, z, yaw)) in nearby.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        let _ = write!(out, "[{id},{x:.3},{y:.3},{z:.3},{yaw:.2}]");
    }
    out.push_str("]}");

    *MOTION.lock() = out;
}

/// Clears [`EXPORTING`] even if the scan panics, so one bad export does not
/// freeze the viewer forever.
struct ExportGuard;

impl Drop for ExportGuard {
    fn drop(&mut self) {
        EXPORTING.store(false, Ordering::SeqCst);
    }
}

struct Frame {
    world: String,
    center: ChunkPos,
    x: f64,
    y: f64,
    z: f64,
    yaw: f32,
    pitch: f32,
    name: String,
    health: u32,
    food: u32,
    /// When the components above were read, in epoch milliseconds. The block
    /// scan runs for up to a second afterwards, so the viewer compares this
    /// against motion frames to keep the freshest position on screen.
    updated_ms: u64,
}

/// Another entity in the world, flattened for JSON.
struct EntityFrame {
    /// ECS index, stable for the life of the entity. The motion feed sends the
    /// same number, so the viewer can move a marker instead of rebuilding it.
    id: u32,
    kind: &'static str,
    name: Option<String>,
    /// Item id for `minecraft:item` entities, so a dropped log is not a box.
    item: Option<&'static str>,
    x: f64,
    y: f64,
    z: f64,
    yaw: f32,
    health: Option<f32>,
    distance: f64,
}

fn build_snapshot(
    chunks: &[(ChunkPos, Arc<RwLock<Chunk>>)],
    min_y: i32,
    y_min: i32,
    y_max: i32,
    frame: &Frame,
    entities: &[EntityFrame],
) -> Value {
    // The palette holds whole block states, not just ids: two stair states with
    // different facings are different entries, so the viewer's inspect card can
    // show `facing=east` and a chest can be turned to match its `facing`.
    // Reserve slot 0 for air, the same spelling `BlockTrait::id()` returns.
    let mut palette: Vec<Value> = vec![json!({ "id": "air", "props": {} })];
    let mut palette_indexes: HashMap<BlockState, usize> =
        HashMap::from([(BlockState::AIR, 0usize)]);
    // Two base36 digits cap the palette at 1296 states, which a busy 5×5 area
    // with stairs, fences and waterlogged leaves can reach. Once it is full a
    // new state reuses the entry of a block with the same id, so the block
    // still renders correctly and only its extra properties are lost.
    let mut palette_by_id: HashMap<&'static str, usize> = HashMap::from([("air", 0usize)]);
    let mut exported = Vec::new();

    for (chunk_pos, chunk) in chunks {
        let chunk = chunk.read();
        let mut layers = Vec::new();

            for y in y_min..=y_max {
                let mut data = String::with_capacity(512);
                let mut has_blocks = false;

                for z in 0..16u8 {
                    for x in 0..16u8 {
                        let block_pos = ChunkBlockPos::new(x, y, z);
                        let index = match chunk.get_block_state(&block_pos, min_y) {
                            Some(state) => index_for(
                                state,
                                &mut palette,
                                &mut palette_indexes,
                                &mut palette_by_id,
                            ),
                            None => 0,
                        };
                        if index != 0 {
                            has_blocks = true;
                        }
                        let encoded = encode_index(index);
                        data.push(encoded[0]);
                        data.push(encoded[1]);
                    }
                }

                if has_blocks {
                    layers.push(json!({ "y": y, "blocks": data }));
                }
            }

        exported.push(json!({ "x": chunk_pos.x, "z": chunk_pos.z, "layers": layers }));
    }

    let updated = frame.updated_ms / 1000;

    let sense = crate::sense::latest();
    let sense_json = json!({
        "hz": crate::sense::rate_hz(),
        "seq": sense.as_ref().map(|perception| perception.seq).unwrap_or(0),
        "age_ms": sense.as_ref().map(|perception| perception.sampled_at.elapsed().as_millis()).unwrap_or(0),
        "nearby": sense.as_ref().map(|perception| perception.nearby.len()).unwrap_or(0),
    });

    json!({
        "updated": updated,
        "updated_ms": frame.updated_ms,
        "status": "online",
        "world": frame.world,
        "bot": {
            "x": frame.x,
            "y": frame.y,
            "z": frame.z,
            "yaw": frame.yaw,
            "pitch": frame.pitch,
            "name": frame.name,
            "health": frame.health,
            "food": frame.food
        },
        "min_y": min_y,
        "y_min": y_min,
        "y_max": y_max,
        "sense": sense_json,
        "chunk_count": exported.len(),
        "palette": palette,
        "chunks": exported,
        "entities": entities
            .iter()
            .map(|entity| json!({
                "id": entity.id,
                "kind": entity.kind,
                "name": entity.name,
                "item": entity.item,
                "x": entity.x,
                "y": entity.y,
                "z": entity.z,
                "yaw": entity.yaw,
                "health": entity.health,
                "distance": entity.distance,
            }))
            .collect::<Vec<_>>()
    })
}

fn index_for(
    state: BlockState,
    palette: &mut Vec<Value>,
    map: &mut HashMap<BlockState, usize>,
    by_id: &mut HashMap<&'static str, usize>,
) -> usize {
    if let Some(&index) = map.get(&state) {
        return index;
    }
    let block = state.to_trait();
    if palette.len() >= MAX_PALETTE {
        return by_id.get(block.id()).copied().unwrap_or(MAX_PALETTE - 1);
    }
    // `property_map` allocates, so it runs once per state in the snapshot and
    // never inside the 211k-block loop.
    let props: serde_json::Map<String, Value> = block
        .property_map()
        .into_iter()
        .map(|(key, value)| (key.to_owned(), Value::String(value.to_owned())))
        .collect();
    let index = palette.len();
    palette.push(json!({ "id": block.id(), "props": props }));
    map.insert(state, index);
    by_id.entry(block.id()).or_insert(index);
    index
}

fn encode_index(index: usize) -> [char; 2] {
    let index = index.min(MAX_PALETTE - 1);
    [
        char::from_digit((index / 36) as u32, 36).unwrap_or('z'),
        char::from_digit((index % 36) as u32, 36).unwrap_or('z'),
    ]
}

fn write_snapshot(json: &str) {
    let contents = format!("window.WORLD_STATE = {json};\n");
    if let Some(parent) = std::path::Path::new(OUTPUT_PATH).parent() {
        let _ = fs::create_dir_all(parent);
    }
    let temp = format!("{OUTPUT_PATH}.tmp");
    if fs::write(&temp, contents).is_ok() {
        let _ = fs::remove_file(OUTPUT_PATH);
        let _ = fs::rename(&temp, OUTPUT_PATH);
    }
}
