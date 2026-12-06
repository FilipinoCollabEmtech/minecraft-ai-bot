//! Exports the chunks currently loaded by the bot so the standalone
//! World Viewer can render them. Runs in azalea's GameTick schedule.

use std::{collections::HashMap, fs, time::{SystemTime, UNIX_EPOCH}};

use azalea::{
    app::{App, Plugin},
    core::{position::{ChunkBlockPos, ChunkPos}, tick::GameTick},
    physics::PhysicsSystems,
    ecs::{self as bevy_ecs, prelude::*},
    entity::{LocalEntity, LookDirection, Position},
    entity::metadata::Health,
    local_player::Hunger,
    player::GameProfileComponent,
    world::{WorldName, Worlds},
};
use serde_json::json;

const OUTPUT_PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/viewer/world_state.js");
const TICKS_PER_SNAPSHOT: u32 = 40; // 2 seconds at 20 TPS
const CHUNK_RADIUS: i32 = 2; // 5x5 chunks around the bot
const BELOW_BOT: i32 = 8;
const ABOVE_BOT: i32 = 24;
const MAX_PALETTE: usize = 36 * 36;

#[derive(Resource, Default)]
struct ViewerTick(u32);

pub struct WorldViewerPlugin;

impl Plugin for WorldViewerPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<ViewerTick>()
            .add_systems(GameTick, export_world.after(PhysicsSystems));
    }
}

fn export_world(
    worlds: Res<Worlds>,
    mut tick: ResMut<ViewerTick>,
    players: Query<(&WorldName, &Position, Option<&LookDirection>, Option<&Health>, Option<&Hunger>, Option<&GameProfileComponent>), With<LocalEntity>>,
) {
    tick.0 += 1;
    if tick.0 % TICKS_PER_SNAPSHOT != 0 {
        return;
    }

    let Ok((world_name, position, look, health, hunger, profile)) = players.single() else {
        return;
    };
    let Some(world_arc) = worlds.get(world_name) else {
        return;
    };
    let world = world_arc.read();

    let min_y = world.chunks.min_y();
    let world_top = min_y + world.chunks.height() as i32 - 1;
    let bot_y = position.y.floor() as i32;
    let y_min = (bot_y - BELOW_BOT).max(min_y);
    let y_max = (bot_y + ABOVE_BOT).min(world_top);
    let center = ChunkPos::from(position);

    let mut palette = vec!["minecraft:air".to_owned()];
    let mut palette_indexes: HashMap<String, usize> =
        HashMap::from([("minecraft:air".to_owned(), 0usize)]);
    let mut chunks = Vec::new();

    for dz in -CHUNK_RADIUS..=CHUNK_RADIUS {
        for dx in -CHUNK_RADIUS..=CHUNK_RADIUS {
            let chunk_pos = ChunkPos::new(center.x + dx, center.z + dz);
            let Some(chunk_arc) = world.chunks.get(&chunk_pos) else {
                continue;
            };
            let chunk = chunk_arc.read();
            let mut layers = Vec::new();

            for y in y_min..=y_max {
                let mut data = String::with_capacity(512);
                let mut has_blocks = false;

                for z in 0..16u8 {
                    for x in 0..16u8 {
                        let block_pos = ChunkBlockPos::new(x, y, z);
                        let name = chunk
                            .get_block_state(&block_pos, min_y)
                            .map(|state| state.to_trait().id().to_owned())
                            .unwrap_or_else(|| "minecraft:air".to_owned());
                        let index = index_for(&name, &mut palette, &mut palette_indexes);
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

            chunks.push(json!({ "x": chunk_pos.x, "z": chunk_pos.z, "layers": layers }));
        }
    }

    let yaw = look.map(|l| l.y_rot()).unwrap_or(0.0);
    let pitch = look.map(|l| l.x_rot()).unwrap_or(0.0);
    let updated = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let bot_name = profile.map(|p| p.0.name.clone()).unwrap_or_else(|| "JaxBot".to_owned());
    let bot_health = health.map(|h| h.0 as u32).unwrap_or(20);
    let bot_food = hunger.map(|h| h.food).unwrap_or(20);

    let sense = crate::sense::latest();
    let sense_json = json!({
        "hz": crate::sense::rate_hz(),
        "seq": sense.as_ref().map(|p| p.seq).unwrap_or(0),
        "age_ms": sense.as_ref().map(|p| p.sampled_at.elapsed().as_millis()).unwrap_or(0),
        "nearby": sense.as_ref().map(|p| p.nearby.len()).unwrap_or(0),
    });

    let snapshot = json!({
        "updated": updated,
        "status": "online",
        "world": world_name.0.to_string(),
        "bot": {
            "x": position.x,
            "y": position.y,
            "z": position.z,
            "yaw": yaw,
            "pitch": pitch,
            "name": bot_name,
            "health": bot_health,
            "food": bot_food
        },
        "min_y": min_y,
        "y_min": y_min,
        "y_max": y_max,
        "sense": sense_json,
        "chunk_count": chunks.len(),
        "palette": palette,
        "chunks": chunks
    });

    write_snapshot(&snapshot.to_string());
}

fn index_for(name: &str, palette: &mut Vec<String>, map: &mut HashMap<String, usize>) -> usize {
    if let Some(&index) = map.get(name) {
        return index;
    }
    if palette.len() >= MAX_PALETTE {
        return MAX_PALETTE - 1;
    }
    let index = palette.len();
    palette.push(name.to_owned());
    map.insert(name.to_owned(), index);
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
