//! Move generation policy layered over azalea's move generators.
//!
//! azalea produces walk, ascend, descend, diagonal and parkour edges, and its
//! executor drives them tick by tick. What it does not do is respect our search
//! bubble or refuse dangerous drops, so [`successors`] is a thin wrapper that
//! runs azalea's generators and then applies:
//!
//! - the ±[`bubble::BUBBLE`] clamp, so the search never leaves the sampled area;
//! - the water-bucket gate, so a 3-block drop is only taken when an MLG landing
//!   is available;
//! - our cost floors (walk 1, jump 2, drop 1.5, break 10, MLG 4).
//!
//! The floors are lower bounds, not replacements. azalea's costs are in ticks
//! and account for sprinting, jumping, fall time and the actual mining time of
//! the block with the best hotbar tool; replacing them with flat numbers makes
//! paths measurably worse. Taking the max keeps azalea's estimate whenever it
//! is higher and enforces the one bias we actually want: digging is expensive.
//!
//! Known gap: azalea emits no place-block moves, so `PlaceBlock` is not part of
//! the graph yet. Bridging and pillaring land with the hands/skills phases.

use std::{
    f32::consts::SQRT_2,
    sync::atomic::{AtomicU32, Ordering},
};

use azalea::pathfinder::{
    moves::{self, MovesCtx},
    positions::RelBlockPos,
    world::CachedWorld,
};

use super::bubble::BUBBLE;

/// Costs, in abstract units. Floors only; see the module docs.
pub const WALK: f32 = 1.0;
pub const JUMP: f32 = 2.0;
pub const DROP: f32 = 1.5;
pub const BREAK: f32 = 10.0;
pub const MLG: f32 = 4.0;

/// Drops this deep need an MLG landing to be worth taking.
pub const MAX_SAFE_DROP: i32 = 3;

/// Water buckets seen in the last inventory refresh. A global because the
/// successors function is a plain `fn` and cannot capture state.
static WATER_BUCKETS: AtomicU32 = AtomicU32::new(0);

pub fn set_water_buckets(count: u32) {
    WATER_BUCKETS.store(count, Ordering::Relaxed);
}

pub fn has_water_bucket() -> bool {
    WATER_BUCKETS.load(Ordering::Relaxed) > 0
}

/// The successors function installed via
/// `PathfinderOpts::successors_fn`.
pub fn successors(ctx: &mut MovesCtx, node: RelBlockPos) {
    if !in_bubble(ctx.world, node) {
        return;
    }

    moves::basic::basic_move(ctx, node);
    moves::parkour::parkour_move(ctx, node);
    moves::uncommon::uncommon_move(ctx, node);

    apply_policy(ctx, node);
}

fn in_bubble(world: &CachedWorld, node: RelBlockPos) -> bool {
    let origin = world.origin();
    node.x.abs() <= BUBBLE as i16
        && node.z.abs() <= BUBBLE as i16
        && (node.y - origin.y).abs() <= BUBBLE
}

fn apply_policy(ctx: &mut MovesCtx, node: RelBlockPos) {
    let world = ctx.world;
    let mining_cache = ctx.mining_cache;
    let has_bucket = has_water_bucket();

    let generated = std::mem::take(ctx.edges);
    let mut kept = Vec::with_capacity(generated.len());

    for mut edge in generated {
        let target = edge.movement.target;
        if !in_bubble(world, target) {
            continue;
        }

        let drop = node.y - target.y;
        if drop >= MAX_SAFE_DROP && !has_bucket {
            continue;
        }

        edge.cost = edge.cost.max(cost_floor(world, mining_cache, node, target));
        kept.push(edge);
    }

    *ctx.edges = kept;
}

fn cost_floor(
    world: &CachedWorld,
    mining_cache: &azalea::pathfinder::mining::MiningCache,
    node: RelBlockPos,
    target: RelBlockPos,
) -> f32 {
    let diagonal = target.x != node.x && target.z != node.z;
    let horizontal = if diagonal { SQRT_2 } else { 1.0 };
    let dy = target.y - node.y;

    // `cost_for_passing` is 0 when both body cells are already passable and
    // positive when a block has to be broken first.
    let breaks_block = world.cost_for_passing(target, mining_cache) > 0.0;

    if breaks_block {
        BREAK + horizontal
    } else if dy > 0 {
        JUMP * dy as f32 + horizontal
    } else if dy < 0 {
        if -dy >= MAX_SAFE_DROP {
            MLG
        } else {
            DROP + horizontal
        }
    } else {
        WALK * horizontal
    }
}
