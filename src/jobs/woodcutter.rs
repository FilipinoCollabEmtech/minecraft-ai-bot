//! The woodcutter: one sapling spot, cut what grew, plant again.
//!
//! The loop is deliberately dumb about *what* to do — a spot either has logs
//! above it or it does not — because the useful intelligence is in the two
//! things that actually go wrong: a trunk whose faces are buried in leaves, and
//! a log the bot cannot get within reach of. Both are detected and named rather
//! than retried forever.
//!
//! Harvest order is bottom-up. Breaking the base first leaves the rest floating,
//! which is fine: the trunk above stays a full block column, so the next log is
//! exactly as reachable as the one just broken was.

use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

use azalea::{BlockPos, Client, core::direction::Direction};

use crate::{
    hands::{
        approach, chest,
        mine::{self, MineError},
        place,
    },
    inventory, legs, sense,
    task::{self, Stage},
};

use super::JobSpec;

const SAPLING: &str = "oak_sapling";
const LOG: &str = "oak_log";
const LEAF: &str = "oak_leaves";
/// Axes the bot will hold, best first. A missing axe is slow, not fatal.
///
/// Public because `!tools` asks the same question the job does — which axe does
/// the inventory have, and how much is left in it. A second hard-coded list in
/// the chat router would drift.
pub const AXES: [&str; 5] = ["netherite_axe", "diamond_axe", "iron_axe", "stone_axe", "wooden_axe"];
/// How far above the dirt a tree can reach. Oak is 7; 24 leaves room for the
/// odd tall worldgen tree, and costs nothing because the scan is a single world
/// read.
const TRUNK_HEIGHT: i32 = 24;
/// A big oak's branches stay within this many blocks of the trunk.
const BRANCH_RADIUS: i32 = 4;
/// Cap on one tree's log count. A large oak is under sixty; past this the flood
/// fill has escaped into a structure.
const MAX_TREE_LOGS: usize = 512;
/// The six orthogonal neighbours. Branch logs and the cells of a 2x2 trunk are
/// always edge-adjacent to the trunk, never diagonal-only, so a face-connected
/// fill stays inside one tree.
const NEIGHBOURS: [[i32; 3]; 6] = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
];
/// Breaks and skipped logs per tree before the cycle gives up. A tree is under
/// a hundred blocks; past that the scan and the world disagree.
const MAX_WORK_PER_TREE: u32 = 120;
/// All spots idle means everything is growing. Trees take minutes, so this is a
/// poll interval, not a timeout.
const IDLE_POLL: Duration = Duration::from_secs(5);
/// Longest wait for a spot's chunk before calling it a failure. A chunk arrives
/// in well under a second once the bot is in range; fifteen is already generous.
const LOAD_WAIT: Duration = Duration::from_secs(15);
/// Consecutive spot failures that mean something is wrong with the job, not
/// with one tree.
const MAX_CONSECUTIVE_ERRORS: u32 = 5;
/// Placement attempts per spot. The server's confirmation is a block update on
/// a later tick; one missed window in nine is not a reason to leave the spot
/// empty for the rest of the run.
const PLANT_ATTEMPTS: u32 = 2;
/// Eat below this many hunger points. Regeneration stops below 18 and sprinting
/// below 6; 15 is low enough not to interrupt a tree and high enough that the
/// walk between spots still regenerates.
const EAT_BELOW: u32 = 15;
/// Ticks to stand on a drop before deciding the server has not handed it over.
/// Pickup is checked on the tick the player is close, so eight covers the walk's
/// final step and the round trip.
const PICKUP_TICKS: usize = 8;
/// How many times one run will walk back to the chest for an axe. The chest is
/// the supply; this only stops a wrong chest from becoming an infinite walk.
const MAX_AXE_RESTOCKS: u32 = 3;
/// Leaf/log blockers to mine in one go when a trunk face is buried. Two is the
/// common canopy depth; three leaves headroom without turning a stuck tree into
/// an endless clearing job.
const CLEAR_CHAIN: u32 = 3;

#[derive(Debug, Default)]
pub struct Summary {
    pub trees: u32,
    /// Logs actually picked up, not blocks broken: the number the chest will
    /// receive is the one worth reporting.
    pub logs: u32,
    pub planted: u32,
    pub deposited: u32,
    pub unreachable: u32,
    /// Logs broken whose drops were not collected. Tracked separately so a
    /// partial pickup is visible instead of silently shrinking `logs`.
    pub dropped: u32,
    pub reason: &'static str,
}

impl Summary {
    pub fn line(&self) -> String {
        let mut line = format!(
            "{} trees · {} logs · {} replanted · {} deposited · {} unreachable ({})",
            self.trees,
            self.logs,
            self.planted,
            self.deposited,
            self.unreachable,
            self.reason
        );
        if self.dropped > 0 {
            line.push_str(&format!(" · {} not collected", self.dropped));
        }
        line
    }
}

enum Work {
    Harvested { picked: u32, dropped: u32 },
    Planted,
    Idle,
}

pub async fn run(
    bot: &Client,
    job: &JobSpec,
    stop: &AtomicBool,
) -> Result<Summary, String> {
    let spots = job.spots();
    if spots.is_empty() {
        return Err("no sapling spots".to_owned());
    }
    // Replanting is half the job, so a missing sapling supply is a precondition
    // failure, not something to discover at the first empty spot.
    if count_saplings(bot) == 0 && job.necessities().is_none() {
        return Err("no saplings in the inventory and no necessities chest set".to_owned());
    }

    let mut summary = Summary {
        reason: "stopped",
        ..Summary::default()
    };
    let mut idle_rounds = 0u32;
    let mut errors = 0u32;
    let mut next = 0usize;
    let mut axe_restocks = 0u32;

    // The job is long enough that nobody is reading stdout when it matters.
    // Publishing to the task bus puts the current spot and the running count on
    // `GET /state`, where the viewer already looks.
    task::begin("woodcutter", spots[0]);

    loop {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        // A disconnect leaves every block read unloaded and every break request
        // queued for a client that no longer exists. Stop, and say why.
        if !sense::online() {
            summary.reason = "disconnected";
            break;
        }
        if job.limits.max_trees > 0 && summary.trees >= job.limits.max_trees {
            summary.reason = "max_trees reached";
            break;
        }

        // A farm that starves stops regenerating and then stops tanking hits it
        // never had. Eating is cheap, so it happens before the tool check: the
        // food bar is the one resource that silently runs out mid-tree.
        match bot.hunger().map(|hunger| hunger.food) {
            Ok(food) if food < EAT_BELOW => {
                match inventory::eat_until(bot, &inventory::FOODS, inventory::EAT_TO).await {
                    Ok(Some(eaten)) => println!("[job] ate {eaten} (food {food})"),
                    Ok(None) => println!("[job] food {food} and nothing edible in the inventory"),
                    Err(error) => println!("[job] eat: {error}"),
                }
            }
            _ => {}
        }

        // Better tool in hand is the difference between a 0.35 s and a 3 s log.
        // An axe is spent, not owned: pick one above the retire line, and when
        // every carried axe is worn fetch a replacement from the necessities
        // chest. A chest can itself hold a worn axe, so each withdrawal is
        // checked before the next type is tried. With no usable axe the job
        // swings by hand: the owner repairs worn tools, so spending the last
        // 15% of one is worse than a slower log.
        if inventory::hold_any_above(bot, &AXES, inventory::TOOL_RETIRE_PERCENT)
            .await
            .is_err()
        {
            if axe_restocks < MAX_AXE_RESTOCKS {
                axe_restocks += 1;
                if let Some(chest_pos) = job.necessities() {
                    for axe in AXES {
                        if inventory::hold_any_above(bot, &AXES, inventory::TOOL_RETIRE_PERCENT)
                            .await
                            .is_ok()
                        {
                            break;
                        }
                        match chest::take(bot, chest_pos, axe, 1).await {
                            Ok(0) => continue,
                            Ok(count) => {
                                println!("[job] took {count} {axe} from {chest_pos}");
                            }
                            Err(error) => {
                                println!("[job] axe withdraw from {chest_pos}: {error}");
                                break;
                            }
                        }
                    }
                }
            }
            if inventory::hold_any_above(bot, &AXES, inventory::TOOL_RETIRE_PERCENT)
                .await
                .is_err()
            {
                match hold_bare_hand(bot) {
                    Ok(()) => println!(
                        "[job] no axe above {}% left; cutting by hand",
                        inventory::TOOL_RETIRE_PERCENT
                    ),
                    Err(error) => println!("[job] bare hand: {error}"),
                }
            }
        }

        let spot = spots[next % spots.len()];
        next = next.wrapping_add(1);
        task::note(
            Stage::Plan,
            format!("spot {spot} · {} trees · {} planted", summary.trees, summary.planted),
        );

        match work_spot(bot, job, spot, stop, &mut summary).await {
            Ok(Work::Harvested { picked, dropped }) => {
                summary.trees += 1;
                summary.logs += picked;
                summary.dropped += dropped;
                if dropped > 0 {
                    println!("[job] {dropped} log drop(s) stayed on the ground");
                }
                idle_rounds = 0;
                errors = 0;

                if full_enough(job) {
                    match deposit(bot, job).await {
                        Ok(moved) => summary.deposited += moved,
                        Err(error) => println!("[job] deposit failed: {error}"),
                    }
                }
            }
            Ok(Work::Planted) => {
                summary.planted += 1;
                idle_rounds = 0;
                errors = 0;
            }
            Ok(Work::Idle) => {
                idle_rounds += 1;
                if idle_rounds >= spots.len() as u32 {
                    // Nothing is ready to cut. Put the bag down before waiting:
                    // growth takes minutes, and standing in the farm with logs
                    // still in the inventory is the one thing that looks stuck.
                    if !stop.load(Ordering::Relaxed) && inventory::count(bot, LOG).unwrap_or(0) > 0
                    {
                        match deposit(bot, job).await {
                            Ok(moved) if moved > 0 => {
                                summary.deposited += moved;
                                println!("[job] deposited {moved} logs while waiting");
                            }
                            Ok(_) => {}
                            Err(error) => println!("[job] deposit failed: {error}"),
                        }
                    }
                    println!("[job] every spot is growing; waiting");
                    tokio::time::sleep(IDLE_POLL).await;
                    idle_rounds = 0;
                }
            }
            Err(error) => {
                errors += 1;
                println!("[job] {spot}: {error}");
                if errors >= MAX_CONSECUTIVE_ERRORS {
                    summary.reason = "too many errors";
                    break;
                }
            }
        }
    }

    task::finish(
        !matches!(summary.reason, "disconnected" | "too many errors"),
        format!(
            "{} trees · {} logs · {} planted · {} stored · {}",
            summary.trees, summary.logs, summary.planted, summary.deposited, summary.reason
        ),
    );
    Ok(summary)
}

/// Everything that happens at one sapling spot.
async fn work_spot(
    bot: &Client,
    job: &JobSpec,
    spot: BlockPos,
    stop: &AtomicBool,
    summary: &mut Summary,
) -> Result<Work, String> {
    let above = block_at(bot, spot.up(1));
    if above == "unknown" {
        // Joining or walking into fresh terrain leaves the spot's chunk unloaded
        // for a moment. Waiting is the right answer; an error here is what made
        // a reconnecting bot burn its whole error budget in one second.
        if !wait_loaded(bot, spot.up(1)).await {
            return Err(format!("{} never loaded", spot.up(1)));
        }
    }
    let above = block_at(bot, spot.up(1));
    if !job
        .sapling_area
        .is_none_or(|area| area.contains(spot))
    {
        return Err(format!("{spot} is outside the job's sapling area"));
    }

    if let Some(tree) = scan_tree(bot, spot) {
        let cut = harvest(bot, &tree, stop).await?;
        summary.unreachable += cut.unreachable;

        if cut.broken == 0 {
            // Nothing came down. Counting that as a harvested tree is how the
            // first live run reported "1 trees · 2 logs" while the bot was
            // disconnected and touching nothing.
            if stop.load(Ordering::Relaxed) {
                return Ok(Work::Idle);
            }
            return Err(format!(
                "{} log(s) at {} unreachable from any tile",
                cut.unreachable, tree.base
            ));
        }

        // Replant even after a partial harvest: the sapling only needs the dirt
        // block clear, and leaving the spot empty is worse than leaving a log.
        // A plant failure is reported but must not hide the logs that came down.
        if can_plant_over(bot, spot) {
            match try_plant(bot, job, spot).await {
                Ok(true) => summary.planted += 1,
                Ok(false) => {}
                Err(error) => println!("[job] replant at {spot}: {error}"),
            }
        }
        return Ok(Work::Harvested {
            picked: cut.picked,
            dropped: cut.broken.saturating_sub(cut.picked),
        });
    }

    if above == format!("minecraft:{SAPLING}") || above == SAPLING {
        // Sapling in place, waiting on growth.
        return Ok(Work::Idle);
    }
    if !sense::is_soft(above) {
        // Something else is standing on the dirt — a flower, a dropped block.
        // Not ours to clear blindly.
        return Ok(Work::Idle);
    }

    if try_plant(bot, job, spot).await? {
        Ok(Work::Planted)
    } else {
        Ok(Work::Idle)
    }
}

struct Tree {
    /// Lowest log of the trunk.
    base: BlockPos,
    /// Every log on the tree when the scan happened.
    logs: Vec<BlockPos>,
}

/// Logs above a sapling spot, or `None` when nothing has grown.
///
/// The trunk is the column directly above the dirt; a log off that column is a
/// branch. Membership is decided by flood-filling through adjacent logs, not by
/// a bounding box: on a real farm two spots can be four blocks apart, and a box
/// wide enough for an oak's branches is wide enough to swallow the next tree.
fn scan_tree(bot: &Client, spot: BlockPos) -> Option<Tree> {
    let from = spot.up(1);
    let max_y = from.y + TRUNK_HEIGHT;
    let Ok(world) = bot.world() else {
        return None;
    };
    let world = world.read();

    let is_log_at = |pos: BlockPos| {
        world
            .get_block_state(pos)
            .is_some_and(|state| is_log(state.to_trait().id()))
    };

    // The trunk is the first log in the dirt's own column.
    let mut base = None;
    for y in from.y..=max_y {
        let pos = BlockPos::new(from.x, y, from.z);
        if is_log_at(pos) {
            base = Some(pos);
            break;
        }
    }

    // A 2x2 trunk puts no log over the dirt, so fall back to the nearest one in
    // the search cube.
    let base = base
        .or_else(|| nearest_log(&world, from, max_y))?;

    let mut logs: Vec<BlockPos> = Vec::new();
    let mut stack = vec![base];
    while let Some(pos) = stack.pop() {
        if logs.len() >= MAX_TREE_LOGS {
            break;
        }
        if logs.contains(&pos) || !is_log_at(pos) {
            continue;
        }
        logs.push(pos);
        for [dx, dy, dz] in NEIGHBOURS {
            stack.push(BlockPos::new(pos.x + dx, pos.y + dy, pos.z + dz));
        }
    }

    // The seed can be a log above the true base when the caller passed a log
    // position instead of the dirt, so the base comes from the finished fill.
    let base = *logs
        .iter()
        .min_by_key(|pos| (pos.y, chunky(**pos, from)))?;

    Some(Tree { base, logs })
}

/// Closest log to `from` in the search cube, for trunks that miss the dirt
/// column.
fn nearest_log(
    world: &azalea::world::World,
    from: BlockPos,
    max_y: i32,
) -> Option<BlockPos> {
    let mut best: Option<(i32, BlockPos)> = None;
    for y in from.y..=max_y {
        for x in (from.x - BRANCH_RADIUS)..=(from.x + BRANCH_RADIUS) {
            for z in (from.z - BRANCH_RADIUS)..=(from.z + BRANCH_RADIUS) {
                let pos = BlockPos::new(x, y, z);
                let Some(state) = world.get_block_state(pos) else {
                    continue;
                };
                if !is_log(state.to_trait().id()) {
                    continue;
                }
                let distance = chunky(pos, from);
                if best.is_none_or(|(known, _)| distance < known) {
                    best = Some((distance, pos));
                }
            }
        }
    }
    best.map(|(_, pos)| pos)
}

/// What one tree cost and what it paid.
struct Cut {
    /// Logs the server confirmed broken.
    broken: u32,
    /// Logs no tile could reach.
    unreachable: u32,
    /// Logs actually in the inventory afterwards.
    picked: u32,
}

/// Cut a tree down. Returns logs broken, logs abandoned and logs collected.
///
/// Abandoning is not a failure mode to hide: a log that cannot be reached from
/// any standable tile means the farm needs a step block next to that spot, and
/// the count in the summary is what says so.
async fn harvest(
    bot: &Client,
    tree: &Tree,
    stop: &AtomicBool,
) -> Result<Cut, String> {
    let before = inventory::count(bot, LOG).unwrap_or(0);
    let mut broken = 0u32;
    let mut cleared = 0u32;
    let mut broken_at: Vec<BlockPos> = Vec::new();
    let mut skipped: Vec<BlockPos> = Vec::new();
    let mut attempts = 0u32;
    // Starts on the first swing, not when the walk to the tree begins, so the
    // number means "time to mine this tree".
    let mut cutting_from: Option<Instant> = None;
    // One-wide trunks get the fast route: open a single side lane, cut the two
    // lowest logs through it, then step into the open column. Tried once.
    let column = column_logs(tree);
    let mut lane_tried = false;
    let mut shaft_tried = false;

    loop {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        attempts += 1;
        if attempts > MAX_WORK_PER_TREE {
            return Err(format!(
                "tree at {} did not come down in {attempts} steps",
                tree.base
            ));
        }

        let remaining: Vec<BlockPos> = tree
            .logs
            .iter()
            .copied()
            .filter(|pos| !skipped.contains(pos) && is_log(block_at(bot, *pos)))
            .collect();
        if remaining.is_empty() {
            break;
        }

        let here = BlockPos::from(
            bot.entity()
                .position()
                .map_err(|error| format!("no position: {error}"))?,
        );

        // Fast route for a 1×1 oak: a grown small oak hides its base behind a
        // leaf skirt, and clearing leaves wherever the aim ray happens to hit
        // costs more digs than the logs themselves. The skirt beside the trunk
        // at feet and eye height is what blocks the two lowest logs, so open
        // exactly that column, walk into it, and cut bottom-up. The rest of the
        // trunk is then mined straight up through the open column.
        if !lane_tried
            && let Some(column) = &column
            && let Some(lowest) = column
                .iter()
                .copied()
                .find(|pos| is_log(block_at(bot, *pos)))
        {
            lane_tried = true;
            if let Some((stand, approach, blockers)) = lane_blockers(bot, lowest, here) {
                println!(
                    "[job] lane {} via {} ({} leaf/leaves)",
                    stand,
                    approach,
                    blockers.len()
                );
                let mut opened = true;
                if here != approach
                    && let Err(error) = legs::goto_chained(bot, approach).await
                {
                    println!("[job] lane approach {approach}: {error}");
                    opened = false;
                }
                // The tree clock starts on the first actual swing, after the
                // walk, so it measures mining rather than travel.
                cutting_from.get_or_insert_with(Instant::now);
                for cell in blockers {
                    if !approach::in_reach(bot, cell)
                        && let Err(error) = approach::to(bot, cell).await
                    {
                        println!("[job] lane {cell}: {error}");
                        opened = false;
                        break;
                    }
                    match clear_through(bot, cell).await {
                        Ok(broke) => cleared += broke,
                        Err(error) => {
                            println!("[job] lane {cell}: {error}");
                            opened = false;
                        }
                    }
                }
                // The cleared skirt column is the best place to cut the base
                // logs from, and later the shaft below them. Only walk if the
                // cells really are air now.
                if opened && sense::standable(bot, stand) {
                    if let Err(error) = legs::goto_chained(bot, stand).await {
                        println!("[job] lane stand {stand}: {error}");
                    }
                }
            }
        }

        // Once the two lowest logs are gone the trunk column is open air from
        // the ground up. Step into it and finish the rest straight up: this is
        // the "go to the center" half of the fast route, and it avoids clearing
        // the leaf that sits above the side lane.
        if !shaft_tried
            && let Some(column) = &column
            && let Some(lowest) = column
                .iter()
                .copied()
                .find(|pos| is_log(block_at(bot, *pos)))
            && lowest.y >= column[0].y + 2
        {
            shaft_tried = true;
            let shaft = BlockPos::new(column[0].x, column[0].y, column[0].z);
            if here != shaft
                && sense::standable(bot, shaft)
                && let Err(error) = legs::goto_chained(bot, shaft).await
            {
                println!("[job] shaft {shaft}: {error}");
            }
        }

        // Reachable-and-lowest first: a log already in reach is free to break,
        // and going bottom-up keeps the trunk a solid column to aim through.
        let target = *remaining
            .iter()
            .min_by_key(|pos| (!approach::can_hit(bot, **pos), pos.y, chunky(**pos, here)))
            .expect("remaining is non-empty");

        // Prefer a tile with an unobstructed ray over clearing leaves. This is
        // what makes the tree fast: once the two lowest logs are gone the bot
        // can step into the open column and mine the rest straight up, so most
        // of the leaf skirt never has to be touched. Only when no tile has a
        // clear ray (a trunk buried at eye level) fall back to walking into
        // reach and letting `mine::block` name the leaf to clear.
        if !approach::can_hit(bot, target)
            && let Err(clear) = approach::to_clear(bot, target).await
        {
            println!("[job] no clear sight to {target}: {clear}");
            if !approach::in_reach(bot, target)
                && let Err(error) = approach::to(bot, target).await
            {
                println!("[job] leaving {target}: {error}");
                skipped.push(target);
                continue;
            }
        }

        // The clock starts at the first swing of the tree, not at the walk.
        cutting_from.get_or_insert_with(Instant::now);

        match mine::block(bot, target).await {
            Ok(_) => {
                broken += 1;
                broken_at.push(target);
            }
            // Someone else got there first; the loop rescans.
            Err(MineError::AlreadyAir(_)) => {}
            // A leaf in front of the trunk is the normal case for a tree whose
            // canopy hangs to the base. Clear it and come back to the log. A
            // leaf can itself sit behind another leaf, so follow the chain
            // instead of giving up after one: a two-leaf wall is ordinary for
            // a grown oak, and the one-shot version marked the trunk below it
            // unreachable and left the tree standing.
            Err(MineError::Hidden {
                blocker,
                ref blocker_id,
                ..
            }) if is_log(blocker_id) || is_leaf(blocker_id) => {
                match clear_through(bot, blocker).await {
                    Ok(broke) => cleared += broke,
                    Err(error) => {
                        println!("[job] clearing for {target}: {error}");
                        skipped.push(target);
                    }
                }
            }
            // Out of reach from every tile, no face visible, or the server
            // answered the dig and refused it: nothing to do from here but say
            // so and move on to the next log.
            Err(
                MineError::OutOfReach { .. }
                | MineError::NoSight { .. }
                | MineError::Restored { .. }
                | MineError::Unanswered { .. },
            ) => {
                skipped.push(target);
            }
            Err(error) => return Err(format!("{target}: {error}")),
        }
    }

    // Print the mining time every tree, so a regression in the order shows up in
    // the log without a special watcher. Pickup and replanting happen after this
    // point and are not part of the number.
    if let Some(started) = cutting_from {
        println!(
            "[job] tree at {} mined in {:.1}s · {} logs · {} extra blocks cleared",
            tree.base,
            started.elapsed().as_secs_f32(),
            broken,
            cleared
        );
    }

    // Pickup happens once the tree is down, not between logs: the bot cuts from
    // up to four and a half blocks away, and an item is only collected within
    // about one, so drops left where they fell would sit until they despawn.
    if broken > 0 && !stop.load(Ordering::Relaxed) && sense::online() {
        println!("[job] tree down, sweeping {broken} drop(s)");
        collect_drops(bot, &broken_at, broken, before, stop).await;
    }

    let picked = (inventory::count(bot, LOG).unwrap_or(before) - before).max(0) as u32;

    Ok(Cut {
        broken,
        unreachable: skipped.len() as u32,
        picked,
    })
}

/// Walk over the ground under each broken log until the drops are in hand.
///
/// The server hands an item over on the tick the player is close enough, so the
/// wait after each walk matters: pathfounding ends on a tile edge, not in the
/// centre of the drop. Stops as soon as the inventory shows every log back.
async fn collect_drops(
    bot: &Client,
    drops: &[BlockPos],
    expected: u32,
    before: i32,
    stop: &AtomicBool,
) {
    let mut pending = drops.to_vec();

    while !pending.is_empty() {
        if stop.load(Ordering::Relaxed) || !sense::online() {
            break;
        }
        let gained = inventory::count(bot, LOG).unwrap_or(before) - before;
        if gained >= expected as i32 {
            break;
        }

        let Ok(position) = bot.entity().position() else {
            break;
        };
        let here = BlockPos::from(position);
        let (index, drop) = pending
            .iter()
            .enumerate()
            .min_by_key(|(_, pos)| chunky(**pos, here))
            .expect("pending is non-empty");
        let drop = *drop;
        let target = pickup_goal(bot, drop);
        pending.swap_remove(index);

        // Never hand the pathfinder a cell the bot cannot occupy: a bad goal
        // does not fail fast, it retries until the walk's own timeout.
        let Some(target) = target else {
            println!("[job] no standable ground near {drop}; leaving that drop");
            continue;
        };

        task::note(Stage::Walk, format!("pickup near {target}"));
        match legs::goto_chained(bot, target).await {
            Ok(_) => bot.wait_ticks(PICKUP_TICKS).await,
            Err(error) => println!("[job] pickup walk to {target}: {error}"),
        }
    }
}

/// A ground tile the bot can stand on near where a broken log's drop lands.
///
/// Items fall, so the cell the log occupied is usually not where the drop is.
/// The search walks down from the log and takes the first standable tile whose
/// floor is not leaves. The old version scanned the log's own column top-down
/// and returned the top of a leaf block; the pathfinder then spent the rest of
/// the job trying to climb into the canopy at 100% CPU without ever yielding.
/// Skipping leaf floors also means a branch drop resting on the canopy is left
/// and counted, instead of producing an unreachable walk.
fn pickup_goal(bot: &Client, drop: BlockPos) -> Option<BlockPos> {
    let floor = drop.y.saturating_sub(TRUNK_HEIGHT);
    const RING: [(i32, i32); 9] = [
        (0, 0),
        (1, 0),
        (-1, 0),
        (0, 1),
        (0, -1),
        (1, 1),
        (1, -1),
        (-1, 1),
        (-1, -1),
    ];

    for y in (floor..=drop.y).rev() {
        for (dx, dz) in RING {
            let pos = BlockPos::new(drop.x + dx, y, drop.z + dz);
            if !sense::standable(bot, pos) || is_leaf(block_at(bot, pos.down(1))) {
                continue;
            }
            return Some(pos);
        }
    }

    None
}

/// Put a worn axe away and swing by hand.
///
/// The owner repairs axes between runs, so spending the last 15% of one is worse
/// than a slower log. An empty hotbar slot is a literal fist; any other item
/// that is not a worn tool mines at hand speed and spends no durability.
fn hold_bare_hand(bot: &Client) -> Result<(), String> {
    for (slot, stack) in inventory::hotbar(bot)?.iter().enumerate() {
        if !inventory::retired(stack) {
            return inventory::select(bot, slot as u8);
        }
    }
    Err("every hotbar slot holds a worn tool".to_owned())
}

/// Place a sapling on `spot`, withdrawing from the necessities chest first if
/// the bot is out.
async fn try_plant(bot: &Client, job: &JobSpec, spot: BlockPos) -> Result<bool, String> {
    if count_saplings(bot) == 0 {
        let Some(chest_pos) = job.necessities() else {
            return Err(format!("out of saplings and no chest set for {spot}"));
        };
        let want = job.limits.sapling_batch.max(1);
        match chest::take(bot, chest_pos, SAPLING, want).await {
            Ok(0) => {
                return Err(format!("necessities chest at {chest_pos} has no saplings"));
            }
            Ok(got) => println!("[job] took {got} saplings from {chest_pos}"),
            Err(error) => {
                return Err(format!("sapling withdraw from {chest_pos}: {error}"));
            }
        }
    }

    inventory::hold(bot, "minecraft:oak_sapling").await?;
    // Placement needs the dirt's top face on the crosshair, which is a different
    // requirement from "in reach": walk to a tile that can see it first.
    if let Err(error) = approach::to(bot, spot).await {
        println!("[job] could not get to the planting spot: {error}");
        return Ok(false);
    }

    // The server's confirmation is a block update, and it occasionally lands
    // outside the window on a busy tick — one spot in nine on the first live
    // cycle. One retry costs a fifth of a second and keeps the spot from sitting
    // empty until someone notices.
    let mut last = String::new();
    for attempt in 0..PLANT_ATTEMPTS {
        match place::on_face(bot, spot, Direction::Up, "minecraft:oak_sapling").await {
            Ok(placed) => {
                println!("[job] planted at {}", placed.pos);
                return Ok(true);
            }
            Err(error) => {
                last = error;
                if attempt + 1 < PLANT_ATTEMPTS {
                    bot.wait_ticks(5).await;
                }
            }
        }
    }
    println!("[job] plant failed at {spot}: {last}");
    Ok(false)
}

/// True when the dirt block is clear enough for a sapling on top.
fn can_plant_over(bot: &Client, spot: BlockPos) -> bool {
    let above = block_at(bot, spot.up(1));
    // A sapling already in the cell means the spot is replanted; placing a
    // second one there is a wasted click and a failed-plant line.
    sense::is_soft(above) && above.trim_start_matches("minecraft:") != SAPLING
}

fn is_log(id: &str) -> bool {
    id.trim_start_matches("minecraft:") == LOG
}

fn is_leaf(id: &str) -> bool {
    id.trim_start_matches("minecraft:") == LEAF
}

/// The logs of a one-wide trunk, lowest first, or `None` for a branched or
/// multi-column tree.
///
/// Only a tree whose every log shares the base column gets the lane route: a
/// big oak's branches are not reachable from one side, and the generic sweep
/// already handles them.
fn column_logs(tree: &Tree) -> Option<Vec<BlockPos>> {
    let base = tree.base;
    let mut column: Vec<BlockPos> = tree
        .logs
        .iter()
        .copied()
        .filter(|pos| pos.x == base.x && pos.z == base.z)
        .collect();
    if column.len() < 2 || column.len() != tree.logs.len() {
        return None;
    }
    column.sort_by_key(|pos| pos.y);
    Some(column)
}

/// The skirt cells to clear so the two lowest logs of a one-wide trunk can be
/// cut from the side, and the tile to stand on afterwards.
///
/// The eye sits at `base.y + 1.62`, so the leaves that hide the base log and the
/// one above it are the skirt cells beside the trunk at those two heights.
/// Opening one such column also makes it a legal standing tile (solid floor,
/// air feet and head), which the shaft route later reuses. The nearest side
/// wins; leaf count only breaks a tie, because walking around the tree costs
/// more than one extra leaf.
fn lane_blockers(
    bot: &Client,
    base: BlockPos,
    from: BlockPos,
) -> Option<(BlockPos, BlockPos, Vec<BlockPos>)> {
    const SIDES: [(i32, i32); 4] = [(1, 0), (-1, 0), (0, 1), (0, -1)];
    let mut best: Option<(i32, usize, BlockPos, BlockPos, Vec<BlockPos>)> = None;

    for (dx, dz) in SIDES {
        let stand = BlockPos::new(base.x + dx, base.y, base.z + dz);
        // No floor, no lane: clearing air above a drop is not a standing tile.
        let floor = block_at(bot, stand.down(1));
        if floor == "unknown" || sense::is_soft(floor) {
            continue;
        }

        let mut blockers = Vec::new();
        let mut usable = true;
        for y in [stand.y, stand.y + 1] {
            let cell = BlockPos::new(stand.x, y, stand.z);
            let id = block_at(bot, cell);
            if is_leaf(id) {
                blockers.push(cell);
            } else if !sense::is_soft(id) {
                // A log or branch in the lane is not a skirt cell to clear.
                usable = false;
                break;
            }
        }
        if !usable || blockers.is_empty() {
            continue;
        }

        // Stand on the lane's axis before digging. Clearing from a diagonal
        // position chases the ray through one leaf per row of the canopy; from
        // the axis the leaves are in a straight line, so each dig opens the
        // next and the trunk behind it.
        let Some(approach) = (2..=5).find_map(|d| {
            let tile = BlockPos::new(base.x + dx * d, base.y, base.z + dz * d);
            sense::standable(bot, tile).then_some(tile)
        }) else {
            continue;
        };

        // Nearest side first: walking around the tree to save one leaf costs
        // more than the leaf. Blockers only break a tie.
        let key = (chunky(approach, from), blockers.len());
        if best
            .as_ref()
            .is_none_or(|(dist, count, ..)| key < (*dist, *count))
        {
            best = Some((key.0, key.1, stand, approach, blockers));
        }
    }

    best.map(|(_, _, stand, approach, blockers)| (stand, approach, blockers))
}

/// Break `cell`, following whatever hides it up to [`CLEAR_CHAIN`] deep.
///
/// A skirt leaf can sit behind another leaf, and a blocked aim names the cell
/// directly in front of the eye, not the one that was asked for. Each hidden
/// attempt pushes the wanted cell back on the stack, so after the blocker is
/// gone the original cell is tried again rather than silently abandoned — that
/// one-shot give-up is what used to leave trunks standing.
async fn clear_through(bot: &Client, cell: BlockPos) -> Result<u32, String> {
    let mut pending = vec![cell];
    let mut broke = 0u32;
    let mut tries = 0u32;

    while let Some(want) = pending.pop() {
        tries += 1;
        if tries > 2 * CLEAR_CHAIN + 1 {
            return Err(format!("{cell}: blocker chain did not open in {tries} digs"));
        }
        match mine::block(bot, want).await {
            Ok(_) => broke += 1,
            Err(MineError::AlreadyAir(_)) => {}
            Err(MineError::Hidden {
                blocker,
                ref blocker_id,
                ..
            }) if is_log(blocker_id) || is_leaf(blocker_id) => {
                pending.push(want);
                pending.push(blocker);
            }
            Err(error) => return Err(format!("{want}: {error}")),
        }
    }

    Ok(broke)
}

fn block_at(bot: &Client, pos: BlockPos) -> &'static str {
    sense::id_at(bot, pos).unwrap_or("unknown")
}

/// Poll until the cell's chunk is known, or give up.
async fn wait_loaded(bot: &Client, pos: BlockPos) -> bool {
    let deadline = tokio::time::Instant::now() + LOAD_WAIT;
    loop {
        if sense::id_at(bot, pos).is_some() {
            return true;
        }
        if !sense::online() || tokio::time::Instant::now() >= deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

fn count_saplings(bot: &Client) -> u32 {
    match bot.component::<azalea::entity::inventory::Inventory>() {
        Ok(inventory) => inventory
            .inventory_menu
            .slots()
            .iter()
            .filter(|stack| {
                stack.is_present()
                    && stack.kind().to_str().trim_start_matches("minecraft:") == SAPLING
            })
            .map(|stack| stack.count().max(0) as u32)
            .sum(),
        Err(_) => 0,
    }
}

fn chunky(a: BlockPos, b: BlockPos) -> i32 {
    (a.x - b.x).abs() + (a.z - b.z).abs() + 2 * (a.y - b.y).abs()
}

fn full_enough(job: &JobSpec) -> bool {
    let (used, _) = sense::latest()
        .map(|perception| perception.fullness())
        .unwrap_or((0, 36));
    used >= job.limits.deposit_at_slots
}

/// Move every log in the inventory into the dropoff chest.
async fn deposit(bot: &Client, job: &JobSpec) -> Result<u32, String> {
    let Some(chest_pos) = job.dropoff() else {
        return Ok(0);
    };
    let moved = chest::store(bot, chest_pos, &[LOG]).await?;
    if !moved.stuck.is_empty() {
        return Err(format!(
            "{} did not fit in the chest at {chest_pos}",
            moved.stuck.join(", ")
        ));
    }
    Ok(moved
        .items
        .iter()
        .map(|(_, count)| *count)
        .sum())
}

/// `!tree`: what the scanner sees above a sapling spot, and how much of it the
/// bot could reach without moving.
pub fn inspect(bot: &Client, spot: BlockPos) -> String {
    let above = block_at(bot, spot.up(1));
    let Some(tree) = scan_tree(bot, spot) else {
        return format!(
            "no tree above {spot} · above is {above} · dirt is {}",
            block_at(bot, spot)
        );
    };

    let top = tree.logs.iter().map(|pos| pos.y).max().unwrap_or(tree.base.y);
    let trunk = tree
        .logs
        .iter()
        .filter(|pos| pos.x == tree.base.x && pos.z == tree.base.z)
        .count();
    let reachable = tree
        .logs
        .iter()
        .filter(|pos| approach::can_hit(bot, **pos))
        .count();
    let shape = if tree.logs.len() > 6 || trunk != tree.logs.len() {
        "large"
    } else {
        "small"
    };

    format!(
        "{shape} oak · base {} · {} logs ({} trunk, {} high) · {reachable} in reach from here",
        tree.base,
        tree.logs.len(),
        trunk,
        top - tree.base.y + 1
    )
}
