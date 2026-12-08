//! Perception bus: samples the cheap per-tick facts at 10 Hz and publishes the
//! latest snapshot for chat commands, the job runner and skills.
//!
//! Sampling runs as an ECS system because `Client::nearest_entities` and
//! friends take the ECS lock; calling them from inside a system deadlocks. The
//! system queries components directly instead.

mod blocks;
mod snapshot;

pub use blocks::{around, around_bot, face_rays, id_at, is_soft, sight_blocked, standable};
pub use snapshot::{Nearby, Perception};

use std::{
    sync::{
        LazyLock, RwLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Instant,
};

use azalea::{
    app::{App, Plugin},
    core::tick::GameTick,
    ecs::{self as bevy_ecs, prelude::*},
    entity::{
        EntityKindComponent, LocalEntity, LookDirection, Physics, Position,
        inventory::Inventory, metadata::Health, update_bounding_box,
    },
    local_player::Hunger,
    physics::PhysicsSystems,
};

/// One sample every two game ticks: 10 Hz at 20 TPS.
pub const SAMPLE_DIVISOR: u32 = 2;
/// Entities further than this are dropped from the snapshot.
pub const NEARBY_RADIUS: f64 = 16.0;
/// Cap on the nearby list; only the closest few matter for threats.
const NEARBY_CAP: usize = 16;

#[derive(Resource, Default)]
struct SenseTick(u32);

static LATEST: LazyLock<RwLock<Option<std::sync::Arc<Perception>>>> =
    LazyLock::new(|| RwLock::new(None));
static SAMPLES: AtomicU64 = AtomicU64::new(0);
static STARTED: LazyLock<Instant> = LazyLock::new(Instant::now);
/// Whether the client is currently in a world. A running job must not keep
/// mining into a world that disconnected underneath it: every block read comes
/// back unloaded and every break request goes nowhere.
static ONLINE: AtomicBool = AtomicBool::new(false);

/// Called from the client event handler on spawn and disconnect.
pub fn set_online(online: bool) {
    ONLINE.store(online, Ordering::Relaxed);
}

/// True between spawn and disconnect.
pub fn online() -> bool {
    ONLINE.load(Ordering::Relaxed)
}

/// Latest published snapshot, or `None` before the first sample.
pub fn latest() -> Option<std::sync::Arc<Perception>> {
    LATEST.read().ok().and_then(|slot| slot.clone())
}

/// Average sample rate since process start.
pub fn rate_hz() -> f64 {
    let elapsed = STARTED.elapsed().as_secs_f64();
    if elapsed <= 0.0 {
        return 0.0;
    }
    SAMPLES.load(Ordering::Relaxed) as f64 / elapsed
}

fn publish(snapshot: Perception) {
    if let Ok(mut slot) = LATEST.write() {
        *slot = Some(std::sync::Arc::new(snapshot));
    }
    SAMPLES.fetch_add(1, Ordering::Relaxed);
}

pub struct SensePlugin;

impl Plugin for SensePlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<SenseTick>().add_systems(
            GameTick,
            sample
                .after(PhysicsSystems)
                // These mutate Physics; without an explicit order Bevy warns
                // that sampling could interleave with them.
                .after(update_bounding_box)
                .after(azalea::movement::send_position)
                .after(azalea::attack::handle_attack_queued),
        );
    }
}

#[allow(clippy::type_complexity)]
fn sample(
    mut tick: ResMut<SenseTick>,
    players: Query<
        (
            &Position,
            &Physics,
            Option<&Health>,
            Option<&Hunger>,
            Option<&LookDirection>,
            &Inventory,
        ),
        With<LocalEntity>,
    >,
    others: Query<(&EntityKindComponent, &Position, Option<&Health>), Without<LocalEntity>>,
) {
    tick.0 = tick.0.wrapping_add(1);
    if tick.0 % SAMPLE_DIVISOR != 0 {
        return;
    }

    let Ok((position, physics, health, hunger, look, inventory)) = players.single() else {
        return;
    };

    let menu = &inventory.inventory_menu;
    let player_range = menu.player_slots_range();
    let hotbar_start = *menu.hotbar_slots_range().start();

    let mut nearby: Vec<Nearby> = others
        .iter()
        .filter_map(|(kind, entity_position, entity_health)| {
            let distance = **entity_position - **position;
            let distance = distance.length();
            (distance <= NEARBY_RADIUS).then_some(Nearby {
                kind: kind.0,
                position: **entity_position,
                distance,
                health: entity_health.map(|h| h.0),
            })
        })
        .collect();
    nearby.sort_by(|a, b| a.distance.total_cmp(&b.distance));
    nearby.truncate(NEARBY_CAP);

    publish(Perception {
        sampled_at: Instant::now(),
        seq: tick.0 as u64 / SAMPLE_DIVISOR as u64,
        health: health.map(|h| h.0).unwrap_or(20.0),
        food: hunger.map(|h| h.food).unwrap_or(20),
        saturation: hunger.map(|h| h.saturation).unwrap_or(0.0),
        position: **position,
        velocity: physics.velocity,
        yaw: look.map(|l| l.y_rot()).unwrap_or(0.0),
        pitch: look.map(|l| l.x_rot()).unwrap_or(0.0),
        on_ground: physics.on_ground(),
        fall_distance: physics.fall_distance,
        selected_hotbar: inventory.selected_hotbar_slot,
        hotbar_start,
        player_range: (*player_range.start(), *player_range.end()),
        slots: Perception::slots_from_menu(menu),
        nearby,
    });
}
