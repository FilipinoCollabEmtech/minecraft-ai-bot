//! Hands: the interactions that change the world.
//!
//! Every function here aims first, checks the crosshair, and confirms the world
//! actually changed. azalea's `start_mining` and `block_interact` are forced
//! calls — they send the packet whether or not the bot is looking at the target
//! — so an interaction the server rejects fails silently. Verification is what
//! turns that into a value the job loop can act on.

pub mod approach;
pub mod chest;
pub mod hotbar;
pub mod mine;
pub mod place;

use azalea::{
    BlockPos, Client,
    block::BlockState,
    core::hit_result::{BlockHitResult, HitResult},
};

/// Registry ids of every kind of air.
///
/// `BlockTrait::id()` returns the id without its namespace (`"air"`, not
/// `"minecraft:air"`), unlike `ItemKind::to_str()`. Both spellings are accepted
/// here because callers pass ids from both sources.
pub const AIR: [&str; 3] = ["air", "cave_air", "void_air"];

pub fn is_air(id: &str) -> bool {
    AIR.contains(&id.trim_start_matches("minecraft:"))
}

/// Registry id without the namespace, for the short ids block lookups return.
pub fn bare(id: &str) -> &str {
    id.trim_start_matches("minecraft:")
}

/// Registry id of the block at `pos`, or `"unknown"` when the chunk is not
/// loaded. Callers treat `"unknown"` as "do not touch": acting on a block we
/// cannot see is how a bot mines through a mountain.
pub fn block_id(bot: &Client, pos: BlockPos) -> String {
    block_state(bot, pos)
        .map(|state| state.to_trait().id().to_owned())
        .unwrap_or_else(|| "unknown".to_owned())
}

pub fn block_state(bot: &Client, pos: BlockPos) -> Option<BlockState> {
    let world = bot.world().ok()?;
    world.read().get_block_state(pos)
}

/// The block the crosshair is on, if any.
pub fn crosshair(bot: &Client) -> Option<BlockHitResult> {
    match bot.hit_result().ok()? {
        HitResult::Block(hit) if !hit.miss => Some(hit),
        _ => None,
    }
}

/// Distance from the eyes to the centre of `pos`.
pub fn reach_to(bot: &Client, pos: BlockPos) -> Result<f64, String> {
    let eye = bot
        .entity()
        .eye_position()
        .map_err(|error| format!("no eye position: {error}"))?;
    Ok((eye - pos.center()).length())
}
