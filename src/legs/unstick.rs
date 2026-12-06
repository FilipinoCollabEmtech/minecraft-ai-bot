//! Stall detection and recovery for a running path.
//!
//! azalea's executor has its own node timeout, but it only notices a node it
//! cannot reach. A bot wedged in a 1×1 pit, or standing against a wall while
//! the path says walk, makes no progress without failing any single node
//! quickly. The watchdog watches horizontal position instead: no meaningful
//! movement for [`STALL_AFTER`] while executing means stuck, regardless of what
//! the current node thinks.

use std::time::{Duration, Instant};

use azalea::{
    BlockPos, Client, WalkDirection,
    pathfinder::world::is_block_state_solid,
    prelude::*,
    Vec3,
};

const POLL: Duration = Duration::from_millis(250);
/// How long the bot may stay in one place while executing before it is stuck.
pub const STALL_AFTER: Duration = Duration::from_secs(5);
/// Movement below this per poll counts as standing still.
const PROGRESS_STEP: f64 = 0.2;
const EYE_HEIGHT: f64 = 1.62;

/// Resolves when the bot has stopped making progress mid-path.
///
/// Returns immediately only after executing has begun; time spent calculating
/// a path or mining a blocking block is treated as progress, since both
/// legitimately keep the bot in place.
pub async fn watch_stall(bot: Client) {
    let mut last_position = bot.entity().position().ok();
    let mut last_progress = Instant::now();

    loop {
        tokio::time::sleep(POLL).await;

        if bot.is_goto_target_reached() {
            return;
        }

        let Some(position) = bot.entity().position().ok() else {
            return;
        };

        let mining = bot.is_mining();
        let executing = bot.is_executing_path();

        let moved = last_position
            .map(|last| (position - last).xz().length())
            .unwrap_or(0.0);

        if !executing || mining || moved > PROGRESS_STEP {
            last_progress = Instant::now();
        } else if last_progress.elapsed() > STALL_AFTER {
            return;
        }

        last_position = Some(position);
    }
}

/// Back away from `goal` by up to `distance` blocks, refusing to step into air.
///
/// Returns how far the bot actually moved. Phase 2 only needs the bot out of the
/// corner it was wedged in so the next A* run starts from open ground.
pub async fn retreat(bot: &Client, goal: BlockPos, distance: f64) -> Result<f64, String> {
    let start = bot
        .entity()
        .position()
        .map_err(|error| format!("no position: {error}"))?;

    let goal_center = goal.center();
    let mut away = Vec3::new(
        start.x - goal_center.x,
        0.0,
        start.z - goal_center.z,
    );
    let length = away.length();
    if length < 0.1 {
        // Standing on the goal: use the current heading instead of a zero vector.
        let yaw = f64::from(
            bot.direction()
                .map(|direction| direction.y_rot())
                .unwrap_or(0.0),
        )
        .to_radians();
        away = Vec3::new(yaw.sin(), 0.0, -yaw.cos());
    } else {
        away = away * (1.0 / length);
    }

    let target = start + away * distance;
    let deadline = Instant::now() + Duration::from_millis(1500);

    while Instant::now() < deadline {
        let position = bot
            .entity()
            .position()
            .map_err(|error| format!("lost position: {error}"))?;
        if (position - start).xz().length() >= distance - 0.4 {
            break;
        }

        let ahead = position + away * 0.8;
        if !ground_ahead(bot, ahead) {
            break;
        }

        bot.look_at(target.with_y(position.y + EYE_HEIGHT));
        bot.walk(WalkDirection::Forward);
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    bot.walk(WalkDirection::None);

    let end = bot
        .entity()
        .position()
        .map_err(|error| format!("lost position: {error}"))?;
    Ok((end - start).xz().length())
}

/// Whether the block under `point` is solid enough to stand on.
fn ground_ahead(bot: &Client, point: Vec3) -> bool {
    let below = BlockPos::new(
        point.x.floor() as i32,
        point.y.floor() as i32 - 1,
        point.z.floor() as i32,
    );
    let Ok(world) = bot.world() else {
        return false;
    };
    let state = world.read().get_block_state(below).unwrap_or_default();
    is_block_state_solid(state)
}
