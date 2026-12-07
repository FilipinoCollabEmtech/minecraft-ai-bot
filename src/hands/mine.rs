//! Breaking a block, verified.
//!
//! `Client::start_mining` is a forced call: it tells the client simulation to
//! mine the position regardless of what the bot is looking at. The server still
//! validates reach, so a wrong aim or an out-of-reach block produces a client
//! that believes it mined and a world that did not change. Every attempt here
//! therefore aims, checks the crosshair, and compares the block id afterwards.
//!
//! Aiming is face-by-face, not centre-only. A trunk is a stack of logs: aiming
//! at the centre of the bottom log from above lands on the log stacked on top
//! of it, and the break is refused. The visible face is what the server will
//! accept, so the crosshair is walked around the block's six faces, nearest to
//! the eye first.

use std::time::{Duration, Instant};

use azalea::{
    BlockPos, Client,
    core::{direction::Direction, position::Vec3},
};

use super::{block_id, block_state, crosshair, is_air, reach_to};

/// Vanilla survival block reach is 4.5 blocks; stay inside it so the server
/// agrees the break is legal.
pub const REACH: f64 = 4.0;
/// Obsidian with a diamond pickaxe is ~9 s. Past this the break is being
/// refused, not completed slowly.
const MINE_TIMEOUT: Duration = Duration::from_secs(20);
/// The look direction is applied by an event on the next ticks, and the
/// crosshair raycast follows it.
const AIM_TICKS: usize = 3;
/// How far in front of the face centre to aim, in blocks. Small on purpose:
/// the aim point must be strictly inside the block so the ray enters through
/// that face, but a deeper point makes the entry point slide sideways when the
/// ray is shallow. The perpendicular offsets below keep it off the face edges.
const FACE_INSET: f64 = 0.02;

const FACES: [Direction; 6] = [
    Direction::Up,
    Direction::Down,
    Direction::North,
    Direction::South,
    Direction::East,
    Direction::West,
];

#[derive(Debug)]
pub struct Mined {
    pub pos: BlockPos,
    /// What was there before it broke.
    pub id: String,
}

/// Break the block at `pos`.
pub async fn block(bot: &Client, pos: BlockPos) -> Result<Mined, String> {
    let id = block_id(bot, pos);
    if id == "unknown" {
        return Err(format!("chunk at {pos} is not loaded"));
    }
    if is_air(&id) {
        return Err(format!("{pos} is already air"));
    }

    let reach = reach_to(bot, pos)?;
    if reach > REACH {
        return Err(format!("{pos} is {reach:.1}m away (reach {REACH:.0})"));
    }

    pick_tool(bot, pos);

    let mut blocked_by = None;
    for _ in 0..2 {
        match aim_at(bot, pos).await {
            Ok(()) => {}
            Err(Blocker::HiddenBy(blocker)) => {
                blocked_by = Some(blocker);
                continue;
            }
            Err(Blocker::Nothing) => continue,
        }

        bot.start_mining(pos);

        // `is_mining()` is not a reliable "we started" signal: the Mining
        // component is inserted by an event, so it can still read false on the
        // tick right after the call. Poll the world instead — the block id is
        // the only thing that says the break actually happened — and treat
        // "mining was seen running and then stopped" as the server refusing it.
        let deadline = Instant::now() + MINE_TIMEOUT;
        let mut saw_mining = false;
        loop {
            if block_id(bot, pos) != id {
                return Ok(Mined { pos, id });
            }
            if bot.is_mining() {
                saw_mining = true;
            } else if saw_mining {
                return Err(format!("{pos} ({id}) did not break"));
            }
            if Instant::now() > deadline {
                return Err(format!("mining {pos} did not finish in {MINE_TIMEOUT:?}"));
            }
            bot.wait_ticks(1).await;
        }
    }

    Err(match blocked_by {
        // Naming the occluder is what makes this fixable: the caller either
        // mines it first or moves somewhere the face is visible.
        Some(blocker) => format!("{pos} ({id}) is hidden behind {blocker}"),
        None => format!("{pos} ({id}) did not break"),
    })
}

enum Blocker {
    /// Another block intercepts the ray on every face.
    HiddenBy(BlockPos),
    /// No face produced a crosshair hit at all.
    Nothing,
}

/// Point the crosshair at `pos`, walking the faces nearest the eye first.
async fn aim_at(bot: &Client, pos: BlockPos) -> Result<(), Blocker> {
    let eye = bot
        .entity()
        .eye_position()
        .unwrap_or_else(|_| pos.center());

    let mut faces: Vec<(f64, Vec3)> = FACES
        .iter()
        .map(|face| {
            let point = aim_point(pos, *face, eye);
            (squared_distance(point, eye), point)
        })
        .collect();
    // The nearest face is the one the bot is most likely to see, so it is tried
    // first and the common case costs a single look.
    faces.sort_by(|a, b| a.0.total_cmp(&b.0));

    let mut blocker = None;
    for (_, point) in faces {
        bot.look_at(point);
        bot.wait_ticks(AIM_TICKS).await;

        match crosshair(bot) {
            Some(hit) if hit.block_pos == pos => return Ok(()),
            Some(hit) => blocker = Some(hit.block_pos),
            None => {}
        }
    }

    Err(match blocker {
        Some(blocker) => Blocker::HiddenBy(blocker),
        None => Blocker::Nothing,
    })
}

fn squared_distance(a: Vec3, b: Vec3) -> f64 {
    let dx = a.x - b.x;
    let dy = a.y - b.y;
    let dz = a.z - b.z;
    dx * dx + dy * dy + dz * dz
}

/// A point just in front of `face` that a ray from `eye` is guaranteed to
/// enter the block through.
///
/// Aiming at the face centre is not enough. Blocks and bots both sit on `x.5`
/// coordinates, so the eye and the block frequently share an axis; a ray that
/// keeps that axis constant runs along the boundary plane between two columns
/// of blocks, and the raycast cannot say which one it is inside. Every
/// perpendicular axis is therefore nudged toward the eye and never left at
/// zero, which puts the entry point strictly inside the face rectangle.
fn aim_point(pos: BlockPos, face: Direction, eye: Vec3) -> Vec3 {
    let centre = pos.center();
    let normal = face.normal_vec3();
    let mut point = centre + normal * (0.5 - FACE_INSET);

    let axes: [usize; 2] = if normal.x != 0.0 {
        [1, 2]
    } else if normal.y != 0.0 {
        [0, 2]
    } else {
        [0, 1]
    };

    for axis in axes {
        let delta = component(eye, axis) - component(centre, axis);
        let offset = delta.clamp(-0.25, 0.25);
        let offset = if offset.abs() < 0.05 { 0.2 } else { offset };
        point = with_component(point, axis, component(point, axis) + offset);
    }

    point
}

fn component(value: Vec3, axis: usize) -> f64 {
    match axis {
        0 => value.x,
        1 => value.y,
        _ => value.z,
    }
}

fn with_component(mut value: Vec3, axis: usize, component: f64) -> Vec3 {
    match axis {
        0 => value.x = component,
        1 => value.y = component,
        _ => value.z = component,
    }
    value
}

/// Hold the best tool for the block, if the hotbar has one. Nothing is swapped
/// in from the main inventory: a hand break still works, just slower.
fn pick_tool(bot: &Client, pos: BlockPos) {
    let Some(state) = block_state(bot, pos) else {
        return;
    };
    let Ok(best) = bot.best_tool_in_hotbar_for_block(state) else {
        return;
    };
    if best.percentage_per_tick > 0.0 {
        bot.set_selected_hotbar_slot(best.index as u8);
    }
}
