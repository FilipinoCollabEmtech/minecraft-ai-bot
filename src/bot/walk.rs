//! Straight-line movement used as the Phase 1 connection test.
//!
//! This is not the pathfinder: it walks along the current heading and stops on
//! arrival, timeout, or when progress stalls (wall, ledge, unloaded chunk).
//! Phase 2 replaces it with the bubble A*.

use std::time::{Duration, Instant};

use azalea::{Client, WalkDirection, core::position::Vec3};

const POLL: Duration = Duration::from_millis(100);
const ARRIVED: f64 = 0.6;
const STALL_AFTER: Duration = Duration::from_secs(3);
/// Progress is judged in tenths of a block to ignore physics jitter.
const PROGRESS_STEP: f64 = 0.05;
/// Rough walking speed; only sizes the deadline.
const BLOCKS_PER_SECOND: f64 = 4.0;
const EYE_HEIGHT: f64 = 1.62;

pub struct WalkReport {
    pub requested: f64,
    pub travelled: f64,
    pub elapsed: Duration,
    pub stalled: bool,
}

/// Walk `distance` blocks along the current heading.
///
/// Steering re-aims at the target every poll, so knockback and slopes correct
/// themselves without a controller.
pub async fn walk_straight(bot: Client, distance: f64) -> Result<WalkReport, String> {
    let start = bot
        .entity()
        .position()
        .map_err(|error| format!("no position: {error}"))?;
    let yaw = bot
        .direction()
        .map(|direction| direction.y_rot())
        .unwrap_or(0.0);

    let yaw = f64::from(yaw).to_radians();
    let heading = Vec3::new(-yaw.sin(), 0.0, yaw.cos());
    let target = start + heading * distance;

    let deadline = Duration::from_secs(2) + Duration::from_secs_f64(distance / BLOCKS_PER_SECOND * 2.0);
    let started = Instant::now();
    let mut best_remaining = distance;
    let mut last_progress = started;
    let mut stalled = false;

    loop {
        let position = match bot.entity().position() {
            Ok(position) => position,
            Err(error) => {
                bot.walk(WalkDirection::None);
                return Err(format!("lost position: {error}"));
            }
        };

        let remaining = (target - position).xz().length();
        if remaining <= ARRIVED {
            break;
        }
        if started.elapsed() > deadline {
            break;
        }
        if remaining < best_remaining - PROGRESS_STEP {
            best_remaining = remaining;
            last_progress = Instant::now();
        } else if last_progress.elapsed() > STALL_AFTER {
            stalled = true;
            break;
        }

        bot.look_at(target.with_y(position.y + EYE_HEIGHT));
        bot.walk(WalkDirection::Forward);
        tokio::time::sleep(POLL).await;
    }

    bot.walk(WalkDirection::None);

    let end = bot
        .entity()
        .position()
        .map_err(|error| format!("lost position: {error}"))?;
    Ok(WalkReport {
        requested: distance,
        travelled: (end - start).xz().length(),
        elapsed: started.elapsed(),
        stalled,
    })
}
