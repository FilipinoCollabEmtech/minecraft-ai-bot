//! Chat command router. Everything the bot can be told to do is dispatched
//! from here; the handler itself stays a pure match so later phases can hand
//! work to the job runner instead of doing it inline.

use azalea::{
    BlockPos, Client, WalkDirection,
    core::{direction::Direction, position::Vec3},
    prelude::*,
};
use eyre::Result;

use super::{State, walk};
use crate::{control, hands, inventory, jobs, legs, sense, server, task};

/// Where a command came from, which decides where the answer goes.
///
/// A reply is always mirrored to stdout — that is what a test run reads, and it
/// is the only place the job log lives. Only a command typed by a player is
/// answered in chat: the control API fires commands in bursts, and every answer
/// is a chat packet the server counts. A dozen of them in one tick is Paper's
/// `disconnect.spam`, which drops the bot mid-break and makes the client report
/// a harvest that never happened.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Chat,
    Api,
}

pub async fn handle(bot: Client, event: Event, _state: State) -> Result<()> {
    match event {
        Event::Spawn => {
            sense::set_online(true);
            // A reconnect resends the chunks, so anything remembered about block
            // changes belongs to a world that no longer exists.
            server::reset();
            // The control API needs a live client; a reconnect produces a new
            // one, so it is re-attached here rather than once at startup.
            control::attach(bot.clone());
            say(&bot, Source::Chat, "online. try !help");
        }
        Event::Chat(packet) => {
            let (sender, content) = packet.split_sender_and_content();
            let content = content.trim();
            match sender.as_deref() {
                // Our own message coming back from the server.
                Some(name) if name == bot.username() => {}
                Some(_) => dispatch(&bot, content, Source::Chat).await,
                // Server feedback: command results, plugin notices, join
                // banners. Logged but never echoed — repeating the server into
                // chat is noise, and an auth or protection plugin that cancels
                // a block break says so here and nowhere else.
                None => println!("[chat] {content}"),
            }
        }
        Event::Death(_) => say(&bot, Source::Chat, "respawning..."),
        Event::Disconnect(reason) => {
            sense::set_online(false);
            println!("disconnected: {reason:?}");
        }
        Event::ConnectionFailed(error) => {
            sense::set_online(false);
            eprintln!("connection failed: {error}");
        }
        _ => {}
    }

    Ok(())
}

/// Send a reply and mirror it to stdout.
///
/// The stdout copy is unconditional: commands arrive over the control API as
/// often as from a player, and nobody is reading the game chat then.
pub fn say(bot: &Client, source: Source, text: impl Into<String>) {
    let text = text.into();
    println!("[reply] {text}");
    if source == Source::Chat {
        bot.chat(text);
    }
}

pub async fn dispatch(bot: &Client, message: &str, source: Source) {
    if let Some(rest) = message.strip_prefix("!echo ") {
        say(bot, source, rest);
        return;
    }

    let mut words = message.split_whitespace();
    let command = words.next().unwrap_or_default();

    match command {
        "!ping" => say(bot, source, "pong"),
        "!help" => say(bot, source, 
            "!stats · !inv · !hotbar · !tools · !eat · !hold <item> · !equip <item> <slot> · !near · !block <x y z> · !blocks <kind> [r] · !tree <x y z> · !sight <x y z> · !look <x y z> · !walk <n> · !goto <x y z> · !approach <x y z> · !mine <x y z> · !dig <x y z> · !place <x y z> <item> · !cmd <server command> · !jobs · !job <id> · !stop · !debug sense",
        ),
        "!stats" => stats(bot, source),
        "!inv" => inventory(bot, source),
        "!hotbar" => match inventory::summary(bot) {
            Ok(line) => say(bot, source, line),
            Err(error) => say(bot, source, format!("hotbar: {error}")),
        },
        "!tools" => match inventory::report(bot, &jobs::woodcutter::AXES) {
            Ok(line) => say(bot, source, line),
            Err(error) => say(bot, source, format!("tools: {error}")),
        },
        "!eat" => {
            let bot = bot.clone();
            tokio::spawn(async move {
                match inventory::eat_until(&bot, &inventory::FOODS, inventory::EAT_TO).await {
                    Ok(Some(eaten)) => say(&bot, source, format!("ate {eaten}")),
                    Ok(None) => say(&bot, source, "hunger is already high enough"),
                    Err(error) => say(&bot, source, format!("eat: {error}")),
                }
            });
        }
        "!hold" => {
            let Some(item) = words.next() else {
                say(bot, source, "usage: !hold <item>");
                return;
            };
            let bot = bot.clone();
            let item = item.to_owned();
            tokio::spawn(async move {
                match inventory::hold(&bot, &item).await {
                    Ok(held) => say(&bot, source, match held.displaced {
                        Some(displaced) => format!(
                            "holding {} in slot {} (put away {displaced})",
                            held.item, held.slot
                        ),
                        None => format!("holding {} in slot {}", held.item, held.slot),
                    }),
                    Err(error) => say(&bot, source, format!("hold failed: {error}")),
                }
            });
        }
        "!equip" => {
            let Some(item) = words.next() else {
                say(bot, source, "usage: !equip <item> <head|chest|legs|feet|offhand>");
                return;
            };
            let Some(slot) = words.next().and_then(inventory::Equip::parse) else {
                say(bot, source, "usage: !equip <item> <head|chest|legs|feet|offhand>");
                return;
            };
            let bot = bot.clone();
            let item = item.to_owned();
            tokio::spawn(async move {
                match inventory::equip(&bot, &item, slot).await {
                    Ok(()) => say(&bot, source, format!("equipped {item} ({slot:?})")),
                    Err(error) => say(&bot, source, format!("equip failed: {error}")),
                }
            });
        }
        "!near" => nearby(bot, source),
        "!look" => {
            let coords: Vec<f64> = words.filter_map(|word| word.parse().ok()).collect();
            if coords.len() != 3 {
                say(bot, source, "usage: !look <x> <y> <z>");
                return;
            }
            let target = Vec3::new(coords[0], coords[1], coords[2]);
            bot.look_at(target);
            say(bot, source, format!("looking at {:.1} {:.1} {:.1}", coords[0], coords[1], coords[2]));
        }
        "!walk" => {
            let distance: f64 = words.next().and_then(|word| word.parse().ok()).unwrap_or(0.0);
            if !(0.5..=64.0).contains(&distance) {
                say(bot, source, "usage: !walk <0.5-64 blocks>");
                return;
            }
            if legs::is_busy() {
                say(bot, source, "already pathfinding; !stop first");
                return;
            }
            let bot = bot.clone();
            tokio::spawn(async move {
                match walk::walk_straight(bot.clone(), distance).await {
                    Ok(report) => {
                        let note = if report.stalled { " (stalled)" } else { "" };
                        say(&bot, source, format!(
                            "walked {:.1}/{:.1} blocks in {:.1}s{note}",
                            report.travelled,
                            report.requested,
                            report.elapsed.as_secs_f64()
                        ));
                    }
                    Err(error) => say(&bot, source, format!("walk failed: {error}")),
                }
            });
        }
        "!goto" => {
            let coords: Vec<f64> = words.filter_map(|word| word.parse().ok()).collect();
            if coords.len() != 3 {
                say(bot, source, "usage: !goto <x> <y> <z>");
                return;
            }
            let goal = block_pos(&coords);
            let bot = bot.clone();
            tokio::spawn(async move {
                match legs::goto_chained(&bot, goal).await {
                    Ok(report) => say(&bot, source, format!(
                        "arrived {} {} {} from {} {} {} · {} waypoints · {:.1}s · {} stalls",
                        report.end.x,
                        report.end.y,
                        report.end.z,
                        report.start.x,
                        report.start.y,
                        report.start.z,
                        report.waypoints,
                        report.elapsed.as_secs_f64(),
                        report.stalls
                    )),
                    Err(error) => say(&bot, source, format!("goto failed: {error}")),
                }
            });
        }
        "!stop" => {
            jobs::stop();
            legs::cancel();
            bot.force_stop_pathfinding();
            bot.walk(WalkDirection::None);
            say(bot, source, "stopped");
        }
        "!jobs" => jobs_list(bot, source),
        "!job" => {
            let Some(id) = words.next() else {
                say(bot, source, "usage: !job <id> | !jobs");
                return;
            };
            if id == "stop" {
                jobs::stop();
                say(bot, source, "job stopping");
                return;
            }
            match jobs::start(bot, id) {
                Ok(()) => say(bot, source, format!("job {id} started")),
                Err(error) => say(bot, source, format!("job {id} failed: {error}")),
            }
        }
        "!tree" => {
            let coords: Vec<f64> = words.filter_map(|word| word.parse().ok()).collect();
            if coords.len() != 3 {
                say(bot, source, "usage: !tree <x> <y> <z>  (the dirt block under the sapling)");
                return;
            }
            let spot = block_pos(&coords);
            say(bot, source, jobs::woodcutter::inspect(bot, spot));
        }
        "!sight" => {
            let coords: Vec<f64> = words.filter_map(|word| word.parse().ok()).collect();
            if coords.len() != 3 {
                say(bot, source, "usage: !sight <x> <y> <z>");
                return;
            }
            let target = block_pos(&coords);
            // Two lines at most: the diagnostic must never be what gets the bot
            // kicked for spamming chat.
            for line in hands::approach::diagnose(bot, target) {
                say(bot, source, line);
            }
        }
        // A server command, for the admin side of running a farm: `/seed` says
        // whether the bot is op, `/setblock` stages a test, `/tp` rescues a bot
        // that boxed itself in. The reply arrives as system chat and is logged
        // with a `[chat]` tag.
        "!cmd" => {
            let command: Vec<&str> = words.collect();
            if command.is_empty() {
                say(bot, source, "usage: !cmd <server command without the slash>");
                return;
            }
            let command = command.join(" ");
            println!("[cmd] /{command}");
            bot.chat(format!("/{command}"));
        }
        "!mine" => {
            let coords: Vec<f64> = words.filter_map(|word| word.parse().ok()).collect();
            if coords.len() != 3 {
                say(bot, source, "usage: !mine <x> <y> <z>");
                return;
            }
            let pos = block_pos(&coords);
            let bot = bot.clone();
            tokio::spawn(async move {
                match hands::mine::block(&bot, pos).await {
                    Ok(mined) => say(&bot, source, format!(
                        "broke {} at {}",
                        mined.id.trim_start_matches("minecraft:"),
                        mined.pos
                    )),
                    Err(error) => say(&bot, source, format!("mine failed: {error}")),
                }
            });
        }
        // Walk to a block and break it. The two halves are one command because
        // that is the whole interaction a player has with the world: point at a
        // block, go to it, hit it. The viewer's button is this command.
        "!dig" => {
            let coords: Vec<f64> = words.filter_map(|word| word.parse().ok()).collect();
            if coords.len() != 3 {
                say(bot, source, "usage: !dig <x> <y> <z>");
                return;
            }
            let pos = block_pos(&coords);
            if task::active() {
                say(bot, source, "busy with another task; !stop first");
                return;
            }
            let bot = bot.clone();
            tokio::spawn(async move {
                task::begin("dig", pos);
                let outcome = dig_and_break(&bot, pos).await;
                match outcome {
                    Ok(id) => {
                        task::finish(true, format!("server confirmed {pos} -> air"));
                        say(&bot, source, format!("dug {} at {pos}", id.trim_start_matches("minecraft:")));
                    }
                    Err(error) => {
                        task::finish(false, format!("{error}"));
                        say(&bot, source, format!("dig failed: {error}"));
                    }
                }
            });
        }
        // The hand-built breaker: same block, packets assembled here instead of
        // by azalea's mining plugin. Each mode answers a different question
        // about what the server will accept.
        "!digraw" => {
            let args: Vec<&str> = words.collect();
            if args.len() < 4 {
                say(bot, source, "usage: !digraw <x> <y> <z> <swing|hold|spam|abort> [ticks]");
                return;
            }
            let coords: Vec<f64> = args[..3]
                .iter()
                .filter_map(|word| word.parse().ok())
                .collect();
            if coords.len() != 3 {
                say(bot, source, "coordinates must be three numbers");
                return;
            }
            let Some(mode) = hands::mine::RawMode::parse(args[3]) else {
                say(bot, source, "mode must be swing, hold, spam or abort");
                return;
            };
            let hold: usize = args.get(4).and_then(|word| word.parse().ok()).unwrap_or(120);
            if task::active() {
                say(bot, source, "busy with another task; !stop first");
                return;
            }
            let pos = block_pos(&coords);
            let bot = bot.clone();
            tokio::spawn(async move {
                task::begin("digraw", pos);
                match hands::mine::block_raw(&bot, pos, mode, hold).await {
                    Ok(mined) => {
                        task::finish(true, format!("server confirmed {pos} -> air"));
                        say(&bot, source, format!(
                            "raw {mode:?} broke {} at {pos}",
                            mined.id.trim_start_matches("minecraft:")
                        ));
                    }
                    Err(error) => {
                        task::finish(false, format!("{error}"));
                        say(&bot, source, format!("raw {mode:?} failed: {error}"));
                    }
                }
            });
        }
        "!approach" => {
            let coords: Vec<f64> = words.by_ref().take(3).filter_map(|word| word.parse().ok()).collect();
            if coords.len() != 3 {
                say(bot, source, "usage: !approach <x> <y> <z>");
                return;
            }
            let target = block_pos(&coords);
            let bot = bot.clone();
            tokio::spawn(async move {
                let hit = hands::approach::can_hit(&bot, target);
                match hands::approach::to(&bot, target).await {
                    Ok(reached) => say(&bot, source, format!(
                        "at {} ({}) · can hit {target}: {}",
                        reached.stand,
                        if reached.moved { "walked" } else { "already there" },
                        hands::approach::can_hit(&bot, target)
                    )),
                    Err(error) => say(&bot, source, format!(
                        "approach failed (in reach from here: {hit}): {error}"
                    )),
                }
            });
        }
        "!place" => {
            let coords: Vec<f64> = words.by_ref().take(3).filter_map(|word| word.parse().ok()).collect();
            let Some(item) = words.next() else {
                say(bot, source, "usage: !place <x> <y> <z> <item>  (places on top of the block)");
                return;
            };
            if coords.len() != 3 {
                say(bot, source, "usage: !place <x> <y> <z> <item>");
                return;
            }
            let support = block_pos(&coords);
            let item = if item.contains(':') {
                item.to_owned()
            } else {
                format!("minecraft:{item}")
            };
            let bot = bot.clone();
            tokio::spawn(async move {
                match hands::place::on_face(&bot, support, Direction::Up, &item).await {
                    Ok(placed) => say(&bot, source, format!(
                        "placed {} at {}",
                        placed.item.trim_start_matches("minecraft:"),
                        placed.pos
                    )),
                    Err(error) => say(&bot, source, format!("place failed: {error}")),
                }
            });
        }
        "!debug" => match words.next() {
            Some("sense") => sense_debug(bot, source),
            _ => say(bot, source, "usage: !debug sense"),
        },
        "!block" => {
            let coords: Vec<f64> = words.filter_map(|word| word.parse().ok()).collect();
            if coords.len() != 3 {
                say(bot, source, "usage: !block <x> <y> <z>");
                return;
            }
            let pos = block_pos(&coords);
            match sense::id_at(bot, pos) {
                Some(id) => say(bot, source, format!("{pos} is {}", id.trim_start_matches("minecraft:"))),
                None => say(bot, source, format!("{pos} is not loaded")),
            }
        }
        "!blocks" => {
            let Some(kind) = words.next() else {
                say(bot, source, "usage: !blocks <kind> [radius]");
                return;
            };
            let radius: i32 = words.next().and_then(|word| word.parse().ok()).unwrap_or(16);
            let kind = kind.trim_start_matches("minecraft:").to_owned();
            let bot = bot.clone();
            tokio::spawn(async move {
                match sense::around_bot(&bot, radius, Some(&kind)) {
                    Ok(found) if found.is_empty() => {
                        say(&bot, source, format!("no {kind} within {radius} blocks"));
                    }
                    Ok(found) => {
                        let nearest: Vec<String> = found
                            .iter()
                            .take(5)
                            .map(|block| format!("{} {} {}", block.pos.x, block.pos.y, block.pos.z))
                            .collect();
                        say(&bot, source, format!(
                            "{} {kind} within {radius} · nearest {}",
                            found.len(),
                            nearest.join(" | ")
                        ));
                    }
                    Err(error) => say(&bot, source, format!("blocks failed: {error}")),
                }
            });
        }
        _ if message.starts_with('!') => say(bot, source, format!("unknown command {command}; try !help")),
        _ if !message.is_empty() => say(bot, source, message),
        _ => {}
    }
}

/// `[x, y, z]` as a block position, with `floor` so `-0.5` lands on block `-1`
/// rather than `0`.
fn block_pos(coords: &[f64]) -> BlockPos {
    BlockPos::new(
        coords[0].floor() as i32,
        coords[1].floor() as i32,
        coords[2].floor() as i32,
    )
}

fn stats(bot: &Client, source: Source) {
    match sense::latest() {
        Some(perception) => say(bot, source, perception.stats_line()),
        None => say(bot, source, "perception not sampled yet"),
    }
}

fn inventory(bot: &Client, source: Source) {
    match sense::latest() {
        Some(perception) => say(bot, source, perception.inventory_line()),
        None => say(bot, source, "perception not sampled yet"),
    }
}

fn nearby(bot: &Client, source: Source) {
    match sense::latest() {
        Some(perception) => say(bot, source, perception.nearby_line()),
        None => say(bot, source, "perception not sampled yet"),
    }
}

fn sense_debug(bot: &Client, source: Source) {
    let Some(perception) = sense::latest() else {
        say(bot, source, "perception not sampled yet");
        return;
    };
    say(bot, source, format!(
        "{:.1} Hz · seq {} · sample age {} ms · {} nearby",
        sense::rate_hz(),
        perception.seq,
        perception.sampled_at.elapsed().as_millis(),
        perception.nearby.len()
    ));
}

/// Walk to a block and break it, in one task.
///
/// `approach::to` guarantees reach, not sight — a trunk is routinely buried in
/// its own canopy — so a hidden block is not a failure here. The block in front
/// of the ray is cleared first and the target is tried again, twice at most. A
/// tree is a stack of logs; refusing at the first leaf would leave the bot
/// standing next to a tree it cannot touch.
async fn dig_and_break(bot: &Client, pos: BlockPos) -> Result<String, String> {
    for _ in 0..3 {
        task::note(task::Stage::Walk, format!("path to {pos}"));
        hands::approach::to(bot, pos)
            .await
            .map_err(|error| format!("cannot reach {pos}: {error}"))?;

        match hands::mine::block(bot, pos).await {
            Ok(mined) => return Ok(mined.id),
            Err(hands::mine::MineError::Hidden { blocker, .. }) => {
                task::note(
                    task::Stage::Aim,
                    format!("{pos} is behind {blocker}; clearing it"),
                );
                hands::mine::block(bot, blocker)
                    .await
                    .map_err(|error| format!("cannot clear {blocker}: {error}"))?;
            }
            Err(error) => return Err(format!("{error}")),
        }
    }

    Err(format!("{pos} was covered by something that kept growing back"))
}

/// `!jobs`: every saved job and whether it is the one running.
fn jobs_list(bot: &Client, source: Source) {
    match jobs::load() {
        Err(error) => say(bot, source, format!("jobs failed: {error}")),
        Ok(list) if list.is_empty() => say(bot, source, format!(
            "no jobs in {} — save one from the viewer",
            jobs::JOBS_PATH
        )),
        Ok(list) => {
            let running = jobs::running();
            let parts: Vec<String> = list
                .iter()
                .map(|job| {
                    let state = if running.as_deref() == Some(job.id.as_str()) {
                        "running"
                    } else if !job.enabled {
                        "disabled"
                    } else {
                        "idle"
                    };
                    format!(
                        "{} [{}] {} spots",
                        job.id,
                        state,
                        job.sapling_spots.len()
                    )
                })
                .collect();
            say(bot, source, parts.join(" · "));
        }
    }
}
