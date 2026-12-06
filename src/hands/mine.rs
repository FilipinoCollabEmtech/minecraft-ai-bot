//! Breaking a block, verified.
//!
//! `Client::start_mining` is a forced call: it tells the client simulation to
//! mine the position regardless of what the bot is looking at. The server still
//! validates reach, so a wrong aim or an out-of-reach block produces a client
//! that believes it mined and a world that did not change. Every attempt here
//! therefore aims, checks the crosshair, and compares the block id afterwards.

use std::time::{Duration, Instant};

use azalea::{BlockPos, Client};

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

    for attempt in 1..=2 {
        bot.look_at(pos.center());
        bot.wait_ticks(AIM_TICKS).await;

        let aimed = crosshair(bot).is_some_and(|hit| hit.block_pos == pos);
        if !aimed {
            if attempt == 2 {
                return Err(format!("crosshair will not settle on {pos}"));
            }
            continue;
        }

        bot.start_mining(pos);

        let deadline = Instant::now() + MINE_TIMEOUT;
        while bot.is_mining() {
            if Instant::now() > deadline {
                return Err(format!("mining {pos} did not finish in {MINE_TIMEOUT:?}"));
            }
            bot.wait_ticks(1).await;
        }

        if block_id(bot, pos) != id {
            return Ok(Mined { pos, id });
        }
        // Unchanged: the client finished its break and the server ignored it.
        // Re-aim once, then report rather than loop forever.
    }

    Err(format!("{pos} ({id}) did not break"))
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
