//! Legs: reaching a coordinate.
//!
//! azalea's A* and executor do the search and the tick-by-tick movement; this
//! module supplies the policy ([`moves`]), the search bound and chaining
//! ([`bubble`]) and stall recovery ([`unstick`]).

pub mod bubble;
pub mod moves;
pub mod unstick;

use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

use azalea::{
    BlockPos, Client,
    pathfinder::{
        PathfinderOpts, astar::PathfinderTimeout, goals::BlockPosGoal,
    },
    prelude::*,
    registry::builtin::ItemKind,
};

use crate::sense;

/// Only one run at a time: two `goto`s racing on the same client fight over the
/// pathfinder and the movement input.
static BUSY: AtomicBool = AtomicBool::new(false);
/// Set by `!stop`; the trip loop checks it between attempts.
static CANCEL: AtomicBool = AtomicBool::new(false);
/// Give up after this many computations across the whole trip.
const MAX_ATTEMPTS: u32 = 12;
/// Consecutive stalls at one waypoint before the trip is abandoned.
const MAX_STALLS_PER_WAYPOINT: u32 = 3;
const RETREAT_DISTANCE: f64 = 3.0;
/// One waypoint is at most a bubble away. Twice the time a 32-block walk can
/// honestly take is already generous, and it bounds a pathfinder loop that never
/// settles.
const ATTEMPT_TTL: Duration = Duration::from_secs(20);
/// How long a stopped goto gets to unwind before its future is dropped.
///
/// `force_stop_pathfinding` does not always make the pending `goto` resolve:
/// when the client falls behind (100 TPS testing, a leaf-decay flood) the
/// pathfinder's completion event can be lost. Awaiting that future forever kept
/// `BUSY` set, so `!stop` said "stopped" while every later job was refused as
/// "already moving". A stopped walk has nothing left to do, so stop waiting.
const UNWIND_TTL: Duration = Duration::from_secs(1);

#[derive(Debug)]
pub struct GotoReport {
    pub start: BlockPos,
    pub end: BlockPos,
    pub waypoints: usize,
    pub stalls: u32,
    pub elapsed: Duration,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StepOutcome {
    Arrived,
    NoPath,
    Stalled,
    Cancelled,
}

pub fn is_busy() -> bool {
    BUSY.load(Ordering::Relaxed)
}

/// Ask the current trip to stop at the next check.
pub fn cancel() {
    CANCEL.store(true, Ordering::SeqCst);
}

/// Path to `goal`, splitting the trip into bubble-sized waypoints.
pub async fn goto_chained(bot: &Client, goal: BlockPos) -> Result<GotoReport, String> {
    if BUSY.swap(true, Ordering::SeqCst) {
        return Err("already moving; stop first (!stop)".to_owned());
    }
    CANCEL.store(false, Ordering::SeqCst);
    let result = goto_inner(bot, goal).await;
    BUSY.store(false, Ordering::SeqCst);
    result
}

async fn goto_inner(bot: &Client, goal: BlockPos) -> Result<GotoReport, String> {
    let started = std::time::Instant::now();
    let start = current_block(bot)?;

    // Never hand the pathfinder a node the bot cannot occupy. A goal inside a
    // canopy is not "no path": azalea's executor can spend minutes expanding it
    // without ever yielding, so the 20 s attempt cap and `!stop` cannot run.
    // The pickup goal used to return the top of a leaf block for a drop under a
    // tree, which wedged a whole woodcutter run at 100% CPU.
    if !sense::standable(bot, goal) {
        return Err(format!("{goal} is not a standable tile (at {start})"));
    }

    let waypoints = bubble::waypoints(start, goal);
    if waypoints.is_empty() {
        return Ok(GotoReport {
            start,
            end: start,
            waypoints: 0,
            stalls: 0,
            elapsed: started.elapsed(),
        });
    }

    let mut attempts = 0;
    let mut stalls = 0;

    for waypoint in &waypoints {
        let mut stalls_here = 0;

        loop {
            if CANCEL.load(Ordering::SeqCst) {
                CANCEL.store(false, Ordering::SeqCst);
                return Err("stopped".to_owned());
            }

            attempts += 1;
            if attempts > MAX_ATTEMPTS {
                return Err(format!(
                    "gave up after {MAX_ATTEMPTS} path attempts, last waypoint {waypoint}"
                ));
            }

            refresh_supplies();

            match step(bot, *waypoint).await {
                StepOutcome::Arrived => break,
                StepOutcome::Cancelled => return Err("stopped".to_owned()),
                StepOutcome::NoPath => {
                    let at = current_block(bot).unwrap_or(start);
                    return Err(format!("no path to {waypoint} (at {at})"));
                }
                StepOutcome::Stalled => {
                    stalls += 1;
                    stalls_here += 1;
                    let at = current_block(bot).unwrap_or(start);

                    if stalls_here >= MAX_STALLS_PER_WAYPOINT {
                        return Err(format!(
                            "stuck at {at} on the way to {waypoint} after {stalls_here} stalls"
                        ));
                    }

                    println!("stalled at {at}; retreating {RETREAT_DISTANCE} blocks to replan");
                    unstick::retreat(bot, *waypoint, RETREAT_DISTANCE).await?;
                }
            }
        }
    }

    let end = current_block(bot)?;
    Ok(GotoReport {
        start,
        end,
        waypoints: waypoints.len(),
        stalls,
        elapsed: started.elapsed(),
    })
}

/// Run one `goto` with the stall watchdog racing it.
async fn step(bot: &Client, goal: BlockPos) -> StepOutcome {
    let goto = bot.goto_with_opts(
        BlockPosGoal(goal),
        PathfinderOpts::new()
            .successors_fn(moves::successors)
            .allow_mining(true)
            // The search used to insist on a full second before answering any
            // short hop. A woodcutter repositions every few blocks, so that was
            // a visible pause before every step; A* almost always has the
            // optimal path long before 100 ms.
            .min_timeout(PathfinderTimeout::Time(Duration::from_millis(100)))
            .max_timeout(PathfinderTimeout::Time(Duration::from_secs(5))),
    );
    tokio::pin!(goto);

    let watchdog = unstick::watch_stall(bot.clone());
    tokio::pin!(watchdog);

    // `!stop` must interrupt a walk while it is running, not after the next
    // attempt. Polled rather than an atomic await because the flag is a plain
    // static; 100 ms is below the tick a player notices.
    let cancel = async {
        loop {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if CANCEL.load(Ordering::SeqCst) {
                return;
            }
        }
    };
    tokio::pin!(cancel);

    // A hard cap on one attempt. The executor can sit in a replan/execute loop
    // that never resolves and never looks stalled (each replan briefly clears
    // "executing", and patching jiggles the bot enough to look like movement).
    let ttl = tokio::time::sleep(ATTEMPT_TTL);
    tokio::pin!(ttl);

    tokio::select! {
        _ = &mut goto => {}
        _ = &mut cancel => {
            bot.force_stop_pathfinding();
            let _ = tokio::time::timeout(UNWIND_TTL, &mut goto).await;
            return StepOutcome::Cancelled;
        }
        _ = &mut watchdog => {
            bot.force_stop_pathfinding();
            // Let the cancelled goto unwind so the next one starts clean, but
            // never wait on a completion event that may have been dropped.
            let _ = tokio::time::timeout(UNWIND_TTL, &mut goto).await;
            return StepOutcome::Stalled;
        }
        _ = &mut ttl => {
            bot.force_stop_pathfinding();
            let _ = tokio::time::timeout(UNWIND_TTL, &mut goto).await;
            return StepOutcome::Stalled;
        }
    }

    let arrived = current_block(bot)
        .map(|position| position.horizontal_distance_squared_to(goal) <= 4)
        .unwrap_or(false);

    if arrived {
        StepOutcome::Arrived
    } else {
        StepOutcome::NoPath
    }
}

/// Refresh the water-bucket gate from the latest perception snapshot.
///
/// A path may take seconds to calculate, so this is read once per attempt
/// rather than per node; a bucket lost mid-path is a won't-happen in a farm
/// context.
fn refresh_supplies() {
    let buckets = sense::latest()
        .map(|perception| perception.count(ItemKind::WaterBucket))
        .unwrap_or(0);
    moves::set_water_buckets(buckets);
}

fn current_block(bot: &Client) -> Result<BlockPos, String> {
    bot.entity()
        .position()
        .map(BlockPos::from)
        .map_err(|error| format!("no position: {error}"))
}
