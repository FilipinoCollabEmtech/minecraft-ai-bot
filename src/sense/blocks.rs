//! Ad-hoc block queries.
//!
//! Everything that needs to look at blocks — the woodcutter scanner, the
//! control API, `!blocks` — goes through here so there is one definition of
//! "what block is at this position" and one place to bound the cost.
//!
//! Box scans are deliberately lazy and small: 16 blocks is 33³ ≈ 36k reads
//! (a millisecond or two in release). The 10 Hz perception bus never calls
//! this; blocks are queried per job step, not per tick.

use azalea::{BlockPos, Client};

/// Upper bound on the scan radius. 32 costs 65³ ≈ 275k reads, which is already
/// tens of milliseconds; anything larger belongs in a per-job scan, not here.
pub const MAX_RADIUS: i32 = 32;
/// Results are capped so a `/blocks` on a cave does not produce megabytes.
pub const MAX_RESULTS: usize = 4096;

#[derive(Debug, Clone, Copy)]
pub struct Found {
    pub pos: BlockPos,
    /// Interned registry id, e.g. `"minecraft:oak_log"`.
    pub id: &'static str,
}

impl Found {
    /// Registry id without the `minecraft:` namespace.
    pub fn short(&self) -> &'static str {
        self.id.trim_start_matches("minecraft:")
    }
}

/// Registry id of the block at `pos`.
///
/// `None` means the chunk is not loaded; callers must not treat that as air.
pub fn id_at(bot: &Client, pos: BlockPos) -> Option<&'static str> {
    let world = bot.world().ok()?;
    world
        .read()
        .get_block_state(pos)
        .map(|state| state.to_trait().id())
}

/// Every block matching `kind` in a cube of `radius` around `center`.
///
/// `kind` accepts a registry id with or without the `minecraft:` prefix, or
/// `None` for everything that is not air.
pub fn around(
    bot: &Client,
    center: BlockPos,
    radius: i32,
    kind: Option<&str>,
) -> Result<Vec<Found>, String> {
    if !(1..=MAX_RADIUS).contains(&radius) {
        return Err(format!("radius must be 1..={MAX_RADIUS}"));
    }

    let wanted = kind.map(|kind| kind.trim_start_matches("minecraft:"));
    let world = bot
        .world()
        .map_err(|error| format!("no world: {error}"))?;
    let world = world.read();

    let mut found = Vec::new();
    for dy in -radius..=radius {
        for dx in -radius..=radius {
            for dz in -radius..=radius {
                let pos = BlockPos::new(center.x + dx, center.y + dy, center.z + dz);
                let Some(state) = world.get_block_state(pos) else {
                    continue;
                };
                let id = state.to_trait().id();
                if id == "minecraft:air" || id == "minecraft:cave_air" || id == "minecraft:void_air"
                {
                    continue;
                }
                if let Some(wanted) = wanted
                    && id.trim_start_matches("minecraft:") != wanted
                {
                    continue;
                }
                found.push(Found { pos, id });
                if found.len() >= MAX_RESULTS {
                    return Ok(found);
                }
            }
        }
    }

    Ok(found)
}

/// [`around`] against the bot's own position.
pub fn around_bot(
    bot: &Client,
    radius: i32,
    kind: Option<&str>,
) -> Result<Vec<Found>, String> {
    let position = bot
        .entity()
        .position()
        .map_err(|error| format!("no position: {error}"))?;
    around(bot, BlockPos::from(position), radius, kind)
}
