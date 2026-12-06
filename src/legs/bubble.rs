//! Waypoint chaining so a 32-block search bubble can reach goals further than
//! 32 blocks away.
//!
//! A single A* run is clamped to ±[`BUBBLE`] around its start (see
//! [`super::moves::successors`]). Long goals are split into segments shorter
//! than the bubble, with consecutive runs overlapping, so the bot re-plans with
//! fresh world data instead of walking a stale straight line into terrain that
//! was never searched.

use azalea::BlockPos;

/// Half-extent of the search box, in blocks, on every axis.
pub const BUBBLE: i32 = 32;
/// Distance between chained waypoints. Must stay below [`BUBBLE`] so segments
/// overlap and the next run starts inside fresh terrain.
pub const WAYPOINT_STEP: i32 = 24;

/// Split `from -> to` into segments no longer than [`WAYPOINT_STEP`] on any
/// axis, ending exactly on `to`.
pub fn waypoints(from: BlockPos, to: BlockPos) -> Vec<BlockPos> {
    let dx = to.x - from.x;
    let dy = to.y - from.y;
    let dz = to.z - from.z;

    let longest = dx.abs().max(dy.abs()).max(dz.abs());
    let steps = (longest as f64 / WAYPOINT_STEP as f64).ceil().max(1.0) as i32;

    let mut points = Vec::with_capacity(steps as usize);
    for step in 1..=steps {
        let t = step as f64 / steps as f64;
        let point = BlockPos::new(
            from.x + (dx as f64 * t).round() as i32,
            from.y + (dy as f64 * t).round() as i32,
            from.z + (dz as f64 * t).round() as i32,
        );
        if points.last() != Some(&point) {
            points.push(point);
        }
    }
    points
}
