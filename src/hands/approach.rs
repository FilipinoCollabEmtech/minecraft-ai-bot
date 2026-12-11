//! Approach: get close enough to touch a block.
//!
//! Reach is the only thing this primitive guarantees. A clear ray is a
//! preference, not a requirement: a log at the base of an oak is usually buried
//! in its own leaf skirt, so no tile has an unobstructed view of it. Demanding
//! one skips the log entirely and the bot never swings. `mine::block` checks the
//! real crosshair and names whatever is actually in the way, which is how the
//! caller clears a leaf and comes back.
//!
//! Candidate tiles are collected and scored by sight first, then walk length,
//! because the nearest standing spot in a straight line is often across a tree
//! trunk.

use azalea::{BlockPos, Client};

use crate::{hands::mine::REACH, legs, sense};

/// How many candidate tiles to walk to before giving up. Each one is a full
/// pathfind, so this is also the worst-case time budget.
const MAX_CANDIDATES: usize = 4;
/// Eye offset above the feet block's centre, matching the vanilla standing eye
/// height closely enough for a reach test.
const EYE_HEIGHT: f64 = 1.62;
/// Reach is measured to the block centre, so a target whose centre is exactly
/// at range can still be rejected by the server. Stay inside it.
const REACH_MARGIN: f64 = 0.25;

#[derive(Debug)]
pub struct Reached {
    /// The tile the bot is on now.
    pub stand: BlockPos,
    /// False when the bot was already in position.
    pub moved: bool,
}

/// True when `target` is close enough to swing at, regardless of occlusion.
pub fn in_reach(bot: &Client, target: BlockPos) -> bool {
    eye_of(bot).is_some_and(|eye| (eye - target.center()).length() <= REACH - REACH_MARGIN)
}

/// True when `target` is within reach and the eye ray reaches it first.
///
/// A diagnostic and a tie-breaker for tile choice — not a gate on mining. A
/// trunk's lower log is routinely hidden by leaves and is still minable once
/// the leaf is cleared.
pub fn can_hit(bot: &Client, target: BlockPos) -> bool {
    let Some(eye) = eye_of(bot) else {
        return false;
    };
    in_reach(bot, target) && sense::sight_blocked(bot, eye, target).is_none()
}

/// Walk to a tile from which `target` is within reach.
///
/// Returns immediately when the bot is already close enough — a job that breaks
/// a stack of logs bottom-up is in reach for several of them in a row and
/// should not pathfind between them.
pub async fn to(bot: &Client, target: BlockPos) -> Result<Reached, String> {
    let here = BlockPos::from(
        bot.entity()
            .position()
            .map_err(|error| format!("no position: {error}"))?,
    );

    if in_reach(bot, target) {
        return Ok(Reached {
            stand: here,
            moved: false,
        });
    }

    let candidates = candidates(bot, target, here);
    if candidates.is_empty() {
        return Err(format!(
            "no standable tile within {} blocks of {target}",
            REACH as i32
        ));
    }

    let mut last_error = String::new();
    for stand in candidates.iter().take(MAX_CANDIDATES) {
        if let Err(error) = legs::goto_chained(bot, *stand).await {
            last_error = error;
            continue;
        }
        // The path can end a block short of the goal. Check the actual position,
        // not the intended one. Occlusion is left to `mine::block`, which tests
        // the crosshair on the face it aims at.
        if in_reach(bot, target) {
            return Ok(Reached {
                stand: *stand,
                moved: true,
            });
        }
        last_error = format!("stood at {stand} but {target} is still out of reach");
    }

    Err(format!("could not reach {target}: {last_error}"))
}

/// Walk to a tile with a clear sight line to `target`, even when the bot is
/// already within reach.
///
/// `to` stops as soon as the block is in reach, which is wrong for a trunk: the
/// bot can be close enough to swing while every side face is still buried in
/// leaves. Standing under the open part of the column (after the lower logs are
/// gone) gives a clear ray straight up the trunk and needs no leaves cleared at
/// all. Returns an error only when no standable tile has a clear ray; the
/// caller then lets [`super::mine::block`] name and clear the blocker.
pub async fn to_clear(bot: &Client, target: BlockPos) -> Result<Reached, String> {
    let here = BlockPos::from(
        bot.entity()
            .position()
            .map_err(|error| format!("no position: {error}"))?,
    );

    if can_hit(bot, target) {
        return Ok(Reached {
            stand: here,
            moved: false,
        });
    }

    let clear: Vec<BlockPos> = candidates(bot, target, here)
        .into_iter()
        .filter(|stand| sense::sight_blocked(bot, eye_at(*stand), target).is_none())
        .collect();
    if clear.is_empty() {
        return Err(format!(
            "no tile with clear sight to {target} within {} blocks",
            REACH as i32
        ));
    }

    let mut last_error = String::new();
    for stand in clear.iter().take(MAX_CANDIDATES) {
        if let Err(error) = legs::goto_chained(bot, *stand).await {
            last_error = error;
            continue;
        }
        if can_hit(bot, target) {
            return Ok(Reached {
                stand: *stand,
                moved: true,
            });
        }
        last_error = format!("stood at {stand} but {target} is still occluded");
    }

    Err(format!("could not clear sight to {target}: {last_error}"))
}

/// `!sight`: why `target` is or is not minable from where the bot stands.
///
/// Two chat lines, never more. Paper kicks a client that puts a dozen messages
/// into chat in one tick (`disconnect.spam`), and a diagnostic that gets the bot
/// kicked is worse than none. Blocked faces only: six "clear" entries carry no
/// information.
pub fn diagnose(bot: &Client, target: BlockPos) -> Vec<String> {
    let Some(eye) = eye_of(bot) else {
        return vec!["no eye position".to_owned()];
    };
    let reach = (eye - target.center()).length();

    let mut blocked: Vec<String> = Vec::new();
    for (face, hit) in sense::face_rays(bot, eye, target) {
        if let Some(cell) = hit {
            blocked.push(format!(
                "{face:?}<-{cell}({})",
                sense::id_at(bot, cell).unwrap_or("unknown")
            ));
        }
    }
    let sight = if blocked.is_empty() {
        "sight clear".to_owned()
    } else {
        let shown = blocked.len().min(3);
        let more = blocked.len() - shown;
        let mut text = format!("blocked {shown} face(s): {}", blocked[..shown].join(", "));
        if more > 0 {
            text.push_str(&format!(" +{more}"));
        }
        text
    };

    let first = format!(
        "{target} · {reach:.2}m · in reach {} · can hit {} · {sight}",
        reach <= REACH - REACH_MARGIN,
        can_hit(bot, target)
    );

    let tiles = candidates(bot, target, BlockPos::from(eye));
    let listed: Vec<String> = tiles
        .iter()
        .take(4)
        .map(|stand| {
            let clear = sense::sight_blocked(bot, eye_at(*stand), target).is_none();
            format!("{stand}{}", if clear { "" } else { " (no sight)" })
        })
        .collect();
    let second = if listed.is_empty() {
        "no standable tile in reach".to_owned()
    } else {
        format!("{} tile(s): {}", tiles.len(), listed.join(", "))
    };

    vec![first, second]
}

/// Standable tiles inside reach of `target`, clear sight first, then nearest to
/// `from`.
fn candidates(bot: &Client, target: BlockPos, from: BlockPos) -> Vec<BlockPos> {
    let mut found: Vec<(BlockPos, bool)> = Vec::new();

    // A log several blocks up can be reached from the ground: the eye is 1.62
    // above the feet, so tiles four below it are still within four blocks.
    // Three blocks out is needed on a grown oak: leaves fill the head cell of
    // every tile beside the trunk, so the nearest standable ground is on the
    // canopy edge, not against the wood.
    for dy in -4..=2 {
        for dx in -3..=3 {
            for dz in -3..=3 {
                if dx == 0 && dz == 0 && dy >= 0 {
                    // The block's own cell and the cells above it are occupied.
                    // Directly *below* a log is the best place to mine the rest
                    // of the trunk from, so it must stay a candidate.
                    continue;
                }
                let stand = BlockPos::new(target.x + dx, target.y + dy, target.z + dz);
                let eye = eye_at(stand);
                if (eye - target.center()).length() > REACH - REACH_MARGIN {
                    continue;
                }
                if !sense::standable(bot, stand) {
                    continue;
                }
                found.push((stand, sense::sight_blocked(bot, eye, target).is_none()));
            }
        }
    }

    found.sort_by_key(|(stand, clear)| (!*clear, walk_length(*stand, from)));
    found.into_iter().map(|(stand, _)| stand).collect()
}

/// Chebyshev-ish walking distance: vertical steps are the expensive part, so
/// they are weighted like two horizontal blocks.
fn walk_length(a: BlockPos, b: BlockPos) -> i32 {
    (a.x - b.x).abs() + (a.z - b.z).abs() + 2 * (a.y - b.y).abs()
}

fn eye_at(stand: BlockPos) -> azalea::core::position::Vec3 {
    // A bot standing on block `stand` has its feet at `stand.y`, not at the
    // block's centre, so the eye is `EYE_HEIGHT` above the floor of the cell.
    azalea::core::position::Vec3::new(
        stand.x as f64 + 0.5,
        stand.y as f64 + EYE_HEIGHT,
        stand.z as f64 + 0.5,
    )
}

fn eye_of(bot: &Client) -> Option<azalea::core::position::Vec3> {
    bot.entity().eye_position().ok()
}
