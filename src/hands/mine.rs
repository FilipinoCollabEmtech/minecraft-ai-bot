//! Breaking a block, verified.
//!
//! `Client::start_mining` is a forced call: it tells the client simulation to
//! mine the position regardless of what the bot is looking at. The server still
//! validates reach, so a wrong aim or an out-of-reach block produces a client
//! that believes it mined and a world that did not change. Every attempt here
//! therefore aims, checks the crosshair, and waits for the *server* to say the
//! block changed.
//!
//! Aiming is face-by-face, not centre-only. A trunk is a stack of logs: aiming
//! at the centre of the bottom log from above lands on the log stacked on top
//! of it, and the break is refused. The visible face is what the server will
//! accept, so the crosshair is walked around the block's six faces, nearest to
//! the eye first.
//!
//! The dig itself is driven here, not by azalea's mining plugin. 26.3 commits a
//! survival break on `StopDestroyBlock` — the start packet only arms the
//! server's timer, and that timer finishes nothing on its own, which is why a
//! dig held for 550 ticks against a block needing 18 still stood. So the stop is
//! load-bearing, and it has to arrive after the server's timer, which began one
//! round trip after ours, has caught up. Holding longer than needed is safe but
//! costs a farm a second per block, which is why the hold is computed from the
//! tool in hand by vanilla's own formula rather than left to azalea: its table
//! answered "bare hand" for stone with a diamond pickaxe in the hotbar, turning
//! a 6-tick break into 146 ticks. The loop then waits for the server's block
//! update, and never treats its own timer as proof.
//!
//! Creative mode destroys the block on the start packet and hides all of this,
//! which is what made the bug read as "survival is broken" for so long.
//!
//! Every stage reports to [`crate::task`]. A refusal has to say *where* it
//! refused — a client that never began a dig, a server that took the dig and
//! put the block back, and a server that never answered are three different
//! bugs, and they used to print the same sentence.

use std::{
    sync::{
        Mutex,
        atomic::{AtomicU32, Ordering},
    },
    time::{Duration, Instant},
};

use azalea::{
    BlockPos, Client,
    block::BlockState,
    core::{direction::Direction, position::Vec3},
    entity::LookDirection,
    protocol::packets::game::{ServerboundPlayerAction, ServerboundPunch, s_player_action},
    registry::{
        HolderSet,
        builtin::BlockKind,
        item::{ItemStack, components::Tool},
        tags::blocks as block_tags,
    },
};

use super::{block_id, block_state, crosshair, is_air, reach_to};
use crate::{
    server,
    task::{self, Stage},
};

/// Vanilla block reach is 4.5 blocks, measured from the eye to the block centre.
/// The server allows more (`isWithinBlockInteractionRange` plus a buffer), but
/// matching the client keeps the aim, the reach test and the server agreeing.
pub const REACH: f64 = 4.5;
/// How long the whole dig may take, from the start packet to the server's
/// answer.
///
/// The budget is the longest breakable block in the game by hand (obsidian,
/// ~250 ticks at 20 TPS) plus a round trip. Thirty seconds is headroom over
/// that; it exists to stop a stuck dig, not to pace a normal one.
const MINE_TIMEOUT: Duration = Duration::from_secs(30);
/// The look direction is applied by an event on the next ticks, and the
/// crosshair raycast follows it. Two is enough for a client that ticks at 20 Hz;
/// the third was pure delay on every block of a farm.
const AIM_TICKS: usize = 2;
/// How long to keep waiting after the stop packet for the server's answer.
/// A normal answer lands within one or two ticks; a refused break is the only
/// case that reaches this ceiling, and waiting longer only delays the retry.
const SETTLE_TICKS: usize = 8;
/// Ticks held past the computed break time. The server's own timer starts one
/// round trip after ours and rounds to whole ticks. Three covers a LAN round
/// trip; six used to add 150 ms to every block for no benefit.
const HOLD_SLACK: usize = 3;
/// How many times a refused break is retried with a longer hold.
const DIG_ATTEMPTS: usize = 2;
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

/// Why a break did not happen.
///
/// One variant per stage. The caller acts on them — [`MineError::Hidden`] names
/// the block in the way so a woodcutter can clear a leaf and come back — and the
/// viewer shows which stage died.
#[derive(Debug)]
pub enum MineError {
    /// The chunk holding `pos` has not been sent.
    Unloaded(BlockPos),
    /// Something got there first.
    AlreadyAir(BlockPos),
    /// Outside [`REACH`].
    OutOfReach { pos: BlockPos, reach: f64 },
    /// A face-by-face sweep found no view of `pos`; `blocker` is what the ray
    /// hit instead.
    Hidden {
        pos: BlockPos,
        id: String,
        blocker: BlockPos,
        blocker_id: String,
    },
    /// The crosshair never landed on `pos` on any face.
    NoSight { pos: BlockPos, id: String },
    /// The dig ran and was released; the server then sent the same block back.
    /// The server was asked and said no.
    Restored { pos: BlockPos, id: String },
    /// The dig ran and was released; the server sent nothing before the settle
    /// window closed.
    Unanswered { pos: BlockPos, id: String },
    /// The swing started and the block outlasted [`MINE_TIMEOUT`].
    Timeout { pos: BlockPos, id: String },
    /// The client has no local entity yet.
    NoEye,
}

impl std::fmt::Display for MineError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unloaded(pos) => write!(f, "chunk at {pos} is not loaded"),
            Self::AlreadyAir(pos) => write!(f, "{pos} is already air"),
            Self::OutOfReach { pos, reach } => {
                write!(f, "{pos} is {reach:.1}m away (reach {REACH:.1})")
            }
            Self::Hidden {
                pos,
                id,
                blocker,
                blocker_id,
            } => write!(f, "{pos} ({id}) is hidden behind {blocker} ({blocker_id})"),
            Self::NoSight { pos, id } => write!(f, "{pos} ({id}) has no visible face"),
            Self::Restored { pos, id } => {
                write!(f, "{pos} ({id}): the server put the block back")
            }
            Self::Unanswered { pos, id } => {
                write!(f, "{pos} ({id}): the server never answered the dig")
            }
            Self::Timeout { pos, id } => {
                write!(f, "mining {pos} ({id}) did not finish in {MINE_TIMEOUT:?}")
            }
            Self::NoEye => write!(f, "no eye position"),
        }
    }
}

/// Break the block at `pos`.
pub async fn block(bot: &Client, pos: BlockPos) -> Result<Mined, MineError> {
    task::note(Stage::Plan, format!("{pos}"));

    let id = block_id(bot, pos);
    if id == "unknown" {
        return Err(MineError::Unloaded(pos));
    }
    if is_air(&id) {
        return Err(MineError::AlreadyAir(pos));
    }

    let reach = reach_to(bot, pos).map_err(|_| MineError::NoEye)?;
    if reach > REACH {
        return Err(MineError::OutOfReach { pos, reach });
    }

    let Some(state) = block_state(bot, pos) else {
        return Err(MineError::Unloaded(pos));
    };
    let ticks = pick_tool(bot, state);

    task::note(Stage::Aim, format!("{id} at {pos}, {reach:.2}m"));
    aim_at(bot, pos).await.map_err(|blocker| match blocker {
        // Naming the occluder is what makes this fixable: the caller either
        // mines it first or moves somewhere the face is visible.
        Blocker::HiddenBy(blocker, blocker_id) => MineError::Hidden {
            pos,
            id: id.clone(),
            blocker,
            blocker_id,
        },
        Blocker::Nothing => MineError::NoSight {
            pos,
            id: id.clone(),
        },
    })?;

    // The face comes from the crosshair rather than being assumed: the server
    // builds its events from this field, so a made-up face is a lie it can see.
    let Some(dir) = crosshair(bot).map(|hit| hit.direction) else {
        return Err(MineError::NoSight {
            pos,
            id: id.clone(),
        });
    };

    let started = Instant::now();
    let mut hold = ticks + HOLD_SLACK;
    let mut attempt = 0;

    loop {
        attempt += 1;
        let mark = server::sequence();
        task::note(Stage::Hold, format!("start sent, holding {hold} ticks"));
        println!(
            "[dig] start {pos} {id} dir {dir:?} hold {hold} from {}",
            eye_text(bot)
        );
        send_action(bot, s_player_action::Action::StartDestroyBlock, pos, dir, next_seq());

        for tick in 0..hold {
            // The server's update is what ends a dig, and it can land before the
            // hold is over — a tool faster than the estimate, a shared tick.
            if let Some(update) = server::since(pos, mark) {
                println!("[dig] server says {pos} -> {} after {tick} ticks", update.id);
                task::note(Stage::Settle, format!("server said {pos} -> {}", update.id));
                return if update.id == id {
                    Err(MineError::Restored { pos, id })
                } else {
                    Ok(Mined { pos, id })
                };
            }
            if block_id(bot, pos) == "unknown" {
                return Err(MineError::Unloaded(pos));
            }
            // The block can disappear while the dig is held: leaves decay as
            // soon as the trunk around them is gone, and another player can
            // break it. Raw packets do not create a client prediction, so air
            // here is the server-fed world, not optimism. Finishing the hold
            // and then waiting out a 20-tick settle for an event that arrived
            // before the mark is how a leaf used to cost two full digs.
            if is_air(&block_id(bot, pos)) {
                println!("[dig] {pos} is already air, holding stops");
                return Ok(Mined { pos, id });
            }
            if started.elapsed() > MINE_TIMEOUT {
                abort_dig(bot, pos, dir);
                return Err(MineError::Timeout {
                    pos,
                    id: id.clone(),
                });
            }
            // A held left button swings every tick. The server does not need the
            // packets, but sending none would make this a different experiment
            // from the one that proved the stop commits the break.
            bot.write_packet(ServerboundPunch);
            bot.wait_ticks(1).await;
        }

        send_action(bot, s_player_action::Action::StopDestroyBlock, pos, dir, next_seq());
        task::note(Stage::Settle, format!("stop sent after {hold} ticks"));
        println!("[dig] stop {pos} after {hold} ticks");

        match settle(bot, pos, &id, mark).await {
            Dig::Broke => return Ok(Mined { pos, id }),
            // A refused break is a hold that came up short of the server's own
            // timer; one retry at double the estimate covers the round trip.
            Dig::Restored | Dig::Unanswered if attempt < DIG_ATTEMPTS => {
                hold *= 2;
                task::note(Stage::Hold, format!("retrying with a {hold}-tick hold"));
                bot.wait_ticks(2).await;
            }
            Dig::Restored => return Err(MineError::Restored { pos, id }),
            Dig::Unanswered => return Err(MineError::Unanswered { pos, id }),
        }
    }
}

enum Blocker {
    /// Another block intercepts the ray on every face.
    HiddenBy(BlockPos, String),
    /// No face produced a crosshair hit at all.
    Nothing,
}

/// How a dig ended.
enum Dig {
    Broke,
    /// The server sent the same block back: the break was refused.
    Restored,
    /// The server sent nothing at all within the settle window.
    Unanswered,
}

/// Wait for the server to say what happened to the block.
///
/// Silence is not success. The client's prediction of air is not a harvest, and
/// treating it as one is how a job reports trees it never cut.
async fn settle(bot: &Client, pos: BlockPos, id: &str, mark: u64) -> Dig {
    for tick in 0..SETTLE_TICKS {
        if let Some(update) = server::since(pos, mark) {
            task::note(Stage::Settle, format!("server said {pos} -> {}", update.id));
            return if update.id == id {
                Dig::Restored
            } else {
                Dig::Broke
            };
        }
        // The update can predate `mark` (decay, someone else's break) and be
        // applied to the world before the swing started. The block is gone and
        // no event will ever arrive after the mark; waiting the full settle and
        // then retrying with double the hold is pure waste.
        if is_air(&block_id(bot, pos)) {
            task::note(Stage::Settle, format!("{pos} is already air"));
            return Dig::Broke;
        }
        if tick == 0 {
            task::note(Stage::Settle, format!("waiting on {pos}"));
        }
        bot.wait_ticks(1).await;
    }
    Dig::Unanswered
}

/// Cancel a dig that has overrun its budget, so the server stops tracking a
/// block the caller has given up on.
fn abort_dig(bot: &Client, pos: BlockPos, dir: Direction) {
    let seq = next_seq();
    send_action(bot, s_player_action::Action::AbortDestroyBlock, pos, dir, seq);
}

/// The eye position as text, for the `[dig]` trace. The server measures reach
/// from here, so it belongs beside every start and stop.
fn eye_text(bot: &Client) -> String {
    match bot.entity().eye_position() {
        Ok(eye) => format!("{:.2} {:.2} {:.2}", eye.x, eye.y, eye.z),
        Err(_) => "no eye".to_owned(),
    }
}

/// How far through its own dig the client is, 0.0 to 1.0.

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
            Some(hit) => blocker = Some((hit.block_pos, block_id(bot, hit.block_pos))),
            None => {}
        }
    }

    Err(match blocker {
        Some((blocker, blocker_id)) => Blocker::HiddenBy(blocker, blocker_id),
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
///
/// Shared with [`super::place`]: a placement needs the same guarantee for the
/// face it clicks, and computes it here so the two cannot drift apart.
pub(crate) fn aim_point(pos: BlockPos, face: Direction, eye: Vec3) -> Vec3 {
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

/// Hold the fastest tool the hotbar has for this block, and report how many
/// ticks the break will need.
///
/// azalea's `best_tool_in_hotbar_for_block` cannot be trusted here: asked for
/// stone with a diamond pickaxe in the hotbar it answered slot 0 — the stone
/// itself — at bare-hand speed, `0.0067/tick`, which is 146 ticks for a block
/// that takes 6. The arithmetic below is vanilla's.
///
/// The trace prints once per block-and-slot pair it has ever answered. Keying on
/// "changed since last call" is not enough: a farm alternates log and leaves, so
/// every block is a change and one tree still writes two lines per log. A pair
/// is printed the first time it is seen and never again, which is one line per
/// distinct answer per process — a mid-run tool swap is a new pair and does
/// print. `MC_TOOL_TRACE=1` brings the full candidate table back for the case
/// where the answer is wrong and the slot it came from matters.
fn pick_tool(bot: &Client, state: BlockState) -> usize {
    let bare_hand = dig_ticks(state, &ItemStack::Empty);

    let stacks = crate::inventory::hotbar(bot).unwrap_or_default();
    let slots: Vec<(u8, String, i32, usize)> = stacks
        .iter()
        .enumerate()
        .map(|(index, stack)| {
            let (name, count) = match stack.as_present() {
                Some(data) => (data.kind.to_str().trim_start_matches("minecraft:").to_owned(), data.count),
                None => ("empty".to_owned(), 0),
            };
            (index as u8, name, count, dig_ticks(state, stack))
        })
        .collect();

    let id = state.to_trait().id();
    if std::env::var_os("MC_TOOL_TRACE").is_some() {
        let trace = if slots.is_empty() {
            "no inventory".to_owned()
        } else {
            slots
                .iter()
                .map(|(index, name, count, ticks)| format!("{index}:{name} x{count} {ticks}t"))
                .collect::<Vec<_>>()
                .join(", ")
        };
        println!("[tool] {id} :: {trace}");
    }

    let best = slots
        .iter()
        .filter(|(_, name, _, _)| name.as_str() != "empty")
        .min_by_key(|(_, _, _, ticks)| *ticks)
        .cloned();
    // A block hand breaks as fast as the best tool does not want the tool: the
    // axe in hand keeps taking durability for a leaf it does not speed up. An
    // empty hotbar slot is the correct "tool" there, and costs one selection.
    let bare_slot = slots
        .iter()
        .find(|(_, name, _, _)| name == "empty")
        .map_or(NO_SLOT, |(index, ..)| *index);

    let (slot, name, ticks) = match best {
        Some((index, name, _, ticks)) if ticks < bare_hand => (index, name, ticks),
        _ => (bare_slot, "hand".to_owned(), bare_hand),
    };

    let changing = {
        let mut traced = TRACED.lock().unwrap_or_else(|error| error.into_inner());
        let seen = traced.contains(&(id, slot));
        if !seen && traced.len() < TRACE_LIMIT {
            traced.push((id, slot));
        }
        !seen
    };
    if changing {
        println!("[tool] {id}: {name} in slot {slot}, {ticks} ticks (hand {bare_hand})");
    }

    if slot != NO_SLOT
        && let Err(error) = crate::inventory::select(bot, slot)
    {
        println!("[tool] could not select slot {slot}: {error}");
    }
    ticks
}

/// Slot value meaning "keep what is in the hand".
const NO_SLOT: u8 = u8::MAX;

/// Distinct (block, slot) answers already printed, so one line per answer.
///
/// Bounded because it lives for the process: a long session that walks through
/// every block in a build would otherwise accumulate a pair per block, and the
/// trace is for reading by eye, not for keeping.
static TRACED: Mutex<Vec<(&'static str, u8)>> = Mutex::new(Vec::new());
const TRACE_LIMIT: usize = 24;

/// Whether `kind` is in a tool rule's block set.
///
/// `HolderSet::contains` cannot answer this for a named tag. A tag arrives from
/// the item JSON (and from the wire) as the tag's *name* with an empty contents
/// list, so `contains` tests an empty list and says no — which is why every tool
/// reported bare-hand speed. The generated tables under
/// [`azalea::registry::tags::blocks`] hold the real membership; the handful of
/// tags vanilla's tool rules name are mapped here. An unrecognised tag is a
/// miss, never a match: guessing membership would claim a speed the server will
/// not honour.
fn in_set(set: &HolderSet<BlockKind>, kind: BlockKind) -> bool {
    match set {
        HolderSet::Direct { contents } => contents.contains(&kind),
        HolderSet::Named { key, .. } => {
            let tag = match key.path() {
                "incorrect_for_copper_tool" => &*block_tags::INCORRECT_FOR_COPPER_TOOL,
                "incorrect_for_diamond_tool" => &*block_tags::INCORRECT_FOR_DIAMOND_TOOL,
                "incorrect_for_gold_tool" => &*block_tags::INCORRECT_FOR_GOLD_TOOL,
                "incorrect_for_iron_tool" => &*block_tags::INCORRECT_FOR_IRON_TOOL,
                "incorrect_for_netherite_tool" => &*block_tags::INCORRECT_FOR_NETHERITE_TOOL,
                "incorrect_for_stone_tool" => &*block_tags::INCORRECT_FOR_STONE_TOOL,
                "incorrect_for_wooden_tool" => &*block_tags::INCORRECT_FOR_WOODEN_TOOL,
                "mineable/axe" => &*block_tags::MINEABLE_AXE,
                "mineable/hoe" => &*block_tags::MINEABLE_HOE,
                "mineable/pickaxe" => &*block_tags::MINEABLE_PICKAXE,
                "mineable/shovel" => &*block_tags::MINEABLE_SHOVEL,
                "shears_extreme_breaking_speed" => &*block_tags::SHEARS_EXTREME_BREAKING_SPEED,
                "shears_major_breaking_speed" => &*block_tags::SHEARS_MAJOR_BREAKING_SPEED,
                "shears_minor_breaking_speed" => &*block_tags::SHEARS_MINOR_BREAKING_SPEED,
                "sword_efficient" => &*block_tags::SWORD_EFFICIENT,
                "sword_instantly_mines" => &*block_tags::SWORD_INSTANTLY_MINES,
                _ => return false,
            };
            tag.contains(&kind)
        }
    }
}

/// Ticks from the start packet to the break for `stack` against `state`, by
/// vanilla's formula.
///
/// The server decides with its own copy of this arithmetic, so the hold only has
/// to be long enough: being long is not wrong, being short is a refused break.
fn dig_ticks(state: BlockState, stack: &ItemStack) -> usize {
    let block = state.to_trait();
    let behavior = block.behavior();
    if behavior.destroy_time < 0.0 {
        // Unbreakable in survival; no hold will ever be accepted.
        return usize::MAX;
    }
    if behavior.destroy_time == 0.0 {
        return 1;
    }

    let kind = block.as_block_kind();
    let mut speed = 1.0_f32;
    let mut correct = !behavior.requires_correct_tool_for_drops;
    if let Some(tool) = stack.get_component::<Tool>() {
        speed = tool.default_mining_speed;
        for rule in &tool.rules {
            if in_set(&rule.blocks, kind) {
                if let Some(rule_speed) = rule.speed {
                    speed = rule_speed;
                }
                // First matching rule wins, as in vanilla: `incorrect_for_*`
                // is listed before `mineable/*` and carries the refusal.
                correct = correct || rule.correct_for_drops.unwrap_or(false);
                break;
            }
        }
    }
    if speed <= 0.0 {
        speed = 1.0;
    }

    // Mining without the right tool takes 100/30 longer per point of hardness.
    let divisor = if correct { 30.0 } else { 100.0 };
    let progress = (speed / behavior.destroy_time) / divisor;
    if progress >= 1.0 {
        1
    } else {
        (1.0 / progress).ceil() as usize
    }
}

/// How a hand-built dig drives itself.
///
/// azalea's mining plugin owns the face, the tick count and the moment it stops,
/// which makes a refused break indistinguishable from a refused packet. These
/// variants let the caller change one thing at a time and let the server say
/// which shape it takes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RawMode {
    /// `StopDestroyBlock` once our own tick count says the block is done.
    Swing,
    /// Swing and never stop: the server's own timer has to finish it.
    Hold,
    /// Re-send `StartDestroyBlock` every ten ticks while holding.
    Spam,
    /// `AbortDestroyBlock` at the end of the hold instead of a stop.
    Abort,
}

impl RawMode {
    pub fn parse(word: &str) -> Option<Self> {
        match word {
            "swing" => Some(Self::Swing),
            "hold" => Some(Self::Hold),
            "spam" => Some(Self::Spam),
            "abort" => Some(Self::Abort),
            _ => None,
        }
    }
}

/// Sequence numbers for digs that did not go through azalea's mining plugin.
/// Zero means "no prediction", so it starts at one and only grows.
static RAW_SEQ: AtomicU32 = AtomicU32::new(1);

fn next_seq() -> u32 {
    RAW_SEQ.fetch_add(1, Ordering::SeqCst)
}

fn send_action(
    bot: &Client,
    action: s_player_action::Action,
    pos: BlockPos,
    dir: Direction,
    seq: u32,
) {
    bot.write_packet(ServerboundPlayerAction {
        action,
        pos,
        direction: dir,
        seq,
    });
}

/// Break `pos` with packets built here instead of by azalea's mining plugin.
///
/// A dig is four fields the server can see: position, face, sequence and the
/// start/stop pair. azalea decides all four internally, so a failure leaves
/// nothing to change. This sends them itself, holds for `hold` ticks, and
/// reports exactly what the server answered.
pub async fn block_raw(
    bot: &Client,
    pos: BlockPos,
    mode: RawMode,
    hold: usize,
) -> Result<Mined, MineError> {
    task::note(Stage::Plan, format!("{pos} ({mode:?})"));

    let id = block_id(bot, pos);
    if id == "unknown" {
        return Err(MineError::Unloaded(pos));
    }
    if is_air(&id) {
        return Err(MineError::AlreadyAir(pos));
    }
    let reach = reach_to(bot, pos).map_err(|_| MineError::NoEye)?;
    if reach > REACH {
        return Err(MineError::OutOfReach { pos, reach });
    }

    let Some(state) = block_state(bot, pos) else {
        return Err(MineError::Unloaded(pos));
    };
    pick_tool(bot, state);

    task::note(Stage::Aim, format!("{id} at {pos}, {reach:.2}m"));
    aim_at(bot, pos).await.map_err(|blocker| match blocker {
        Blocker::HiddenBy(blocker, blocker_id) => MineError::Hidden {
            pos,
            id: id.clone(),
            blocker,
            blocker_id,
        },
        Blocker::Nothing => MineError::NoSight {
            pos,
            id: id.clone(),
        },
    })?;

    // The face comes from the crosshair rather than being assumed: the server
    // builds its events from this field, so a made-up face is a lie it can see.
    let dir = crosshair(bot)
        .map(|hit| hit.direction)
        .unwrap_or(Direction::Down);

    let mark = server::sequence();
    let seq = next_seq();
    println!(
        "[raw] {mode:?} start {pos} dir {dir:?} seq {seq} hold {hold} from {} look {}",
        eye_text(bot),
        look_text(bot)
    );
    send_action(bot, s_player_action::Action::StartDestroyBlock, pos, dir, seq);
    task::note(Stage::Hold, "raw start sent");

    let limit = match mode {
        RawMode::Hold => hold,
        _ => hold + 60,
    };

    let mut ticks = 0usize;
    loop {
        if let Some(update) = server::since(pos, mark) {
            println!("[raw] server says {pos} -> {} after {ticks} ticks", update.id);
            task::note(Stage::Settle, format!("server said {pos} -> {}", update.id));
            return if update.id == id {
                Err(MineError::Restored { pos, id })
            } else {
                Ok(Mined { pos, id })
            };
        }
        if block_id(bot, pos) == "unknown" {
            return Err(MineError::Unloaded(pos));
        }

        if ticks % 20 == 0 {
            println!(
                "[raw] tick {ticks}/{limit} look {} client says {}",
                look_text(bot),
                block_id(bot, pos)
            );
        }

        // A held left button swings every tick. The server does not need them,
        // but a variant that omits them would confound the result.
        bot.write_packet(ServerboundPunch);

        if ticks == hold {
            let seq = next_seq();
            match mode {
                RawMode::Swing | RawMode::Spam => {
                    println!("[raw] stop at {ticks} ticks (seq {seq})");
                    send_action(bot, s_player_action::Action::StopDestroyBlock, pos, dir, seq);
                }
                RawMode::Abort => {
                    println!("[raw] abort at {ticks} ticks (seq {seq})");
                    send_action(bot, s_player_action::Action::AbortDestroyBlock, pos, dir, seq);
                }
                RawMode::Hold => println!("[raw] {ticks} ticks, never stopping"),
            }
        }

        if mode == RawMode::Spam && ticks > 0 && ticks % 10 == 0 {
            let seq = next_seq();
            send_action(bot, s_player_action::Action::StartDestroyBlock, pos, dir, seq);
            println!("[raw] restart at {ticks} ticks (seq {seq})");
        }

        if ticks >= limit {
            if mode != RawMode::Abort {
                // Leave the server's dig closed rather than swinging at a block
                // the caller has given up on.
                let seq = next_seq();
                send_action(bot, s_player_action::Action::AbortDestroyBlock, pos, dir, seq);
            }
            return Err(MineError::Unanswered { pos, id });
        }

        ticks += 1;
        bot.wait_ticks(1).await;
    }
}

/// The yaw and pitch the client is reporting, for the `[raw]` trace.
///
/// A yaw that moves while a dig is open is the difference between a server that
/// refuses the break and one that thinks the player turned away from it.
fn look_text(bot: &Client) -> String {
    match bot.component::<LookDirection>() {
        Ok(look) => format!("{:.1}/{:.1}", look.y_rot(), look.x_rot()),
        Err(_) => "none".to_owned(),
    }
}
