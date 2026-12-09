//! Ad-hoc block queries.
//!
//! Everything that needs to look at blocks — the woodcutter scanner, the
//! control API, `!blocks` — goes through here so there is one definition of
//! "what block is at this position" and one place to bound the cost.
//!
//! Box scans are deliberately lazy and small: 16 blocks is 33³ ≈ 36k reads
//! (a millisecond or two in release). The 10 Hz perception bus never calls
//! this; blocks are queried per job step, not per tick.

use azalea::{BlockPos, Client, core::{direction::Direction, position::Vec3}};

/// Upper bound on the scan radius. 32 costs 65³ ≈ 275k reads, which is already
/// tens of milliseconds; anything larger belongs in a per-job scan, not here.
pub const MAX_RADIUS: i32 = 32;
/// Results are capped so a `/blocks` on a cave does not produce megabytes.
pub const MAX_RESULTS: usize = 4096;
/// The six faces a sight test walks, in a fixed order so diagnostics line up.
pub const FACES: [Direction; 6] = [
    Direction::Up,
    Direction::Down,
    Direction::North,
    Direction::South,
    Direction::East,
    Direction::West,
];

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
                if matches!(
                    id.trim_start_matches("minecraft:"),
                    "air" | "cave_air" | "void_air"
                ) {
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

/// Blocks that neither carry the bot's weight nor stop a line of sight back
/// toward them. Anything not listed is treated as solid, which fails toward
/// "the bot stays on the path" rather than "the bot walks into a wall".
const SOFT: [&str; 57] = [
    "water",
    "lava",
    "bubble_column",
    "seagrass",
    "tall_seagrass",
    "kelp",
    "kelp_plant",
    "short_grass",
    "tall_grass",
    "fern",
    "large_fern",
    "dead_bush",
    "bush",
    "leaf_litter",
    "sugar_cane",
    "sweet_berry_bush",
    "snow",
    "torch",
    "wall_torch",
    "dandelion",
    "poppy",
    "blue_orchid",
    "allium",
    "azure_bluet",
    "red_tulip",
    "orange_tulip",
    "white_tulip",
    "pink_tulip",
    "oxeye_daisy",
    "cornflower",
    "lily_of_the_valley",
    "wither_rose",
    "sunflower",
    "lilac",
    "rose_bush",
    "peony",
    "brown_mushroom",
    "red_mushroom",
    "crimson_roots",
    "warped_roots",
    "nether_sprouts",
    "vine",
    // Saplings and the other zero-collision plants. A sapling is the one that
    // matters here: the farm stands its crops on dirt, so treating a sapling as
    // a solid floor aims a walk at the cell above it and the pathfinder can
    // never stand there.
    "oak_sapling",
    "spruce_sapling",
    "birch_sapling",
    "jungle_sapling",
    "acacia_sapling",
    "dark_oak_sapling",
    "pale_oak_sapling",
    "cherry_sapling",
    "mangrove_propagule",
    "bamboo_sapling",
    "azalea",
    "flowering_azalea",
    "pink_petals",
    "torchflower",
    "pitcher_plant",
];

/// True for a block that fills no space and blocks no ray.
pub fn is_soft(id: &str) -> bool {
    let id = id.trim_start_matches("minecraft:");
    id == "air" || id == "cave_air" || id == "void_air" || SOFT.contains(&id)
}

/// True for a block the bot cannot stand inside and that a ray will hit.
pub fn is_solid(id: &str) -> bool {
    !is_soft(id) && id != "unknown"
}

/// Feet and head soft, floor solid. The two cells are checked because half the
/// time a candidate tile is inside a bush rather than against a wall.
pub fn standable(bot: &Client, pos: BlockPos) -> bool {
    let (Some(floor), Some(feet), Some(head)) = (
        id_at(bot, pos.down(1)),
        id_at(bot, pos),
        id_at(bot, pos.up(1)),
    ) else {
        return false;
    };
    is_solid(floor) && is_soft(feet) && is_soft(head)
}

/// What stops an eye ray before it reaches `target`, or `None` for clear sight.
///
/// Sight is tested against faces, not the centre. The bot and the block both
/// sit on `.5` coordinates, so a centre ray runs along a cell boundary; worse,
/// on a trunk with another log stacked above it the centre ray clips the upper
/// log before entering through the top face, and a perfectly minable block
/// reads as buried. A player mines by looking at a face, so the block counts as
/// visible when any one of its six face centres can be reached.
///
/// The world is read once for the whole test: `id_at` per step would take the
/// read lock a few hundred times per candidate tile.
pub fn sight_blocked(bot: &Client, eye: Vec3, target: BlockPos) -> Option<BlockPos> {
    let Ok(world) = bot.world() else {
        return Some(target);
    };
    let world = world.read();

    let goal = target.center();
    let mut blocker = None;
    for face in FACES {
        // Just inside the face, so the ray stops inside the target rather than
        // exactly on the boundary plane it shares with the neighbouring cell.
        let end = goal + face.normal_vec3() * 0.45;
        match march(&world, eye, end, target) {
            None => return None,
            Some(hit) => blocker = Some(hit),
        }
    }

    blocker.or(Some(target))
}

/// [`sight_blocked`] keeping the per-face result, for `!sight`.
///
/// Guessing which leaf covers a trunk has been wrong every time: the ray that
/// clips it comes from a cell the geometry argument never considered. The
/// answer is to print what the ray actually hit, per face.
pub fn face_rays(bot: &Client, eye: Vec3, target: BlockPos) -> Vec<(Direction, Option<BlockPos>)> {
    let Ok(world) = bot.world() else {
        return Vec::new();
    };
    let goal = target.center();
    if (goal - eye).length() <= 1e-3 {
        return Vec::new();
    }
    let world = world.read();
    FACES
        .into_iter()
        .map(|face| (face, march(&world, eye, goal + face.normal_vec3() * 0.45, target)))
        .collect()
}

/// Cells the segment `eye → end` enters before reaching `target`.
fn march(
    world: &azalea::world::World,
    eye: Vec3,
    end: Vec3,
    target: BlockPos,
) -> Option<BlockPos> {
    let delta = end - eye;
    let length = delta.length();
    if length <= 1e-3 {
        return None;
    }

    // Steps smaller than a cell: a wall is never tunnelled through.
    let step = 0.2 / length;
    let mut t = step;
    while t < 1.0 {
        let point = eye + delta * t;
        let cell = BlockPos::new(
            point.x.floor() as i32,
            point.y.floor() as i32,
            point.z.floor() as i32,
        );
        if cell != target {
            // An unloaded cell is not "clear" — treating it as clear is how a
            // ray reports sight through terrain that has not arrived yet.
            match world.get_block_state(cell) {
                Some(state) if is_solid(state.to_trait().id()) => return Some(cell),
                Some(_) => {}
                None => return Some(cell),
            }
        }
        t += step;
    }
    None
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
