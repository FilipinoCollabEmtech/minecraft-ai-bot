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
use crate::{control, hands, legs, sense};

pub async fn handle(bot: Client, event: Event, _state: State) -> Result<()> {
    match event {
        Event::Spawn => {
            // The control API needs a live client; a reconnect produces a new
            // one, so it is re-attached here rather than once at startup.
            control::attach(bot.clone());
            say(&bot, "online. try !help");
        }
        Event::Chat(packet) => {
            let (sender, content) = packet.split_sender_and_content();
            if sender.as_deref() == Some(bot.username().as_str()) {
                return Ok(());
            }
            dispatch(&bot, content.trim()).await;
        }
        Event::Death(_) => say(&bot, "respawning..."),
        Event::Disconnect(reason) => println!("disconnected: {reason:?}"),
        Event::ConnectionFailed(error) => eprintln!("connection failed: {error}"),
        _ => {}
    }

    Ok(())
}

/// Send a chat line and mirror it to stdout.
///
/// Commands arrive over the control API as often as from a player, and nobody
/// is reading the game chat then; the stdout copy is what a test run inspects.
pub fn say(bot: &Client, text: impl Into<String>) {
    let text = text.into();
    println!("[reply] {text}");
    bot.chat(text);
}

pub async fn dispatch(bot: &Client, message: &str) {
    if let Some(rest) = message.strip_prefix("!echo ") {
        say(bot, rest);
        return;
    }

    let mut words = message.split_whitespace();
    let command = words.next().unwrap_or_default();

    match command {
        "!ping" => say(bot, "pong"),
        "!help" => say(bot, 
            "!stats · !inv · !near · !block <x y z> · !blocks <kind> [r] · !look <x y z> · !walk <n> · !goto <x y z> · !mine <x y z> · !place <x y z> <item> · !stop · !debug sense",
        ),
        "!stats" => stats(bot),
        "!inv" => inventory(bot),
        "!near" => nearby(bot),
        "!look" => {
            let coords: Vec<f64> = words.filter_map(|word| word.parse().ok()).collect();
            if coords.len() != 3 {
                say(bot, "usage: !look <x> <y> <z>");
                return;
            }
            let target = Vec3::new(coords[0], coords[1], coords[2]);
            bot.look_at(target);
            say(bot, format!("looking at {:.1} {:.1} {:.1}", coords[0], coords[1], coords[2]));
        }
        "!walk" => {
            let distance: f64 = words.next().and_then(|word| word.parse().ok()).unwrap_or(0.0);
            if !(0.5..=64.0).contains(&distance) {
                say(bot, "usage: !walk <0.5-64 blocks>");
                return;
            }
            if legs::is_busy() {
                say(bot, "already pathfinding; !stop first");
                return;
            }
            let bot = bot.clone();
            tokio::spawn(async move {
                match walk::walk_straight(bot.clone(), distance).await {
                    Ok(report) => {
                        let note = if report.stalled { " (stalled)" } else { "" };
                        say(&bot, format!(
                            "walked {:.1}/{:.1} blocks in {:.1}s{note}",
                            report.travelled,
                            report.requested,
                            report.elapsed.as_secs_f64()
                        ));
                    }
                    Err(error) => say(&bot, format!("walk failed: {error}")),
                }
            });
        }
        "!goto" => {
            let coords: Vec<f64> = words.filter_map(|word| word.parse().ok()).collect();
            if coords.len() != 3 {
                say(bot, "usage: !goto <x> <y> <z>");
                return;
            }
            let goal = block_pos(&coords);
            let bot = bot.clone();
            tokio::spawn(async move {
                match legs::goto_chained(&bot, goal).await {
                    Ok(report) => say(&bot, format!(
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
                    Err(error) => say(&bot, format!("goto failed: {error}")),
                }
            });
        }
        "!stop" => {
            legs::cancel();
            bot.force_stop_pathfinding();
            bot.walk(WalkDirection::None);
            say(bot, "stopped");
        }
        "!mine" => {
            let coords: Vec<f64> = words.filter_map(|word| word.parse().ok()).collect();
            if coords.len() != 3 {
                say(bot, "usage: !mine <x> <y> <z>");
                return;
            }
            let pos = block_pos(&coords);
            let bot = bot.clone();
            tokio::spawn(async move {
                match hands::mine::block(&bot, pos).await {
                    Ok(mined) => say(&bot, format!(
                        "broke {} at {}",
                        mined.id.trim_start_matches("minecraft:"),
                        mined.pos
                    )),
                    Err(error) => say(&bot, format!("mine failed: {error}")),
                }
            });
        }
        "!place" => {
            let coords: Vec<f64> = words.by_ref().take(3).filter_map(|word| word.parse().ok()).collect();
            let Some(item) = words.next() else {
                say(bot, "usage: !place <x> <y> <z> <item>  (places on top of the block)");
                return;
            };
            if coords.len() != 3 {
                say(bot, "usage: !place <x> <y> <z> <item>");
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
                    Ok(placed) => say(&bot, format!(
                        "placed {} at {}",
                        placed.item.trim_start_matches("minecraft:"),
                        placed.pos
                    )),
                    Err(error) => say(&bot, format!("place failed: {error}")),
                }
            });
        }
        "!debug" => match words.next() {
            Some("sense") => sense_debug(bot),
            _ => say(bot, "usage: !debug sense"),
        },
        "!block" => {
            let coords: Vec<f64> = words.filter_map(|word| word.parse().ok()).collect();
            if coords.len() != 3 {
                say(bot, "usage: !block <x> <y> <z>");
                return;
            }
            let pos = block_pos(&coords);
            match sense::id_at(bot, pos) {
                Some(id) => say(bot, format!("{pos} is {}", id.trim_start_matches("minecraft:"))),
                None => say(bot, format!("{pos} is not loaded")),
            }
        }
        "!blocks" => {
            let Some(kind) = words.next() else {
                say(bot, "usage: !blocks <kind> [radius]");
                return;
            };
            let radius: i32 = words.next().and_then(|word| word.parse().ok()).unwrap_or(16);
            let kind = kind.trim_start_matches("minecraft:").to_owned();
            let bot = bot.clone();
            tokio::spawn(async move {
                match sense::around_bot(&bot, radius, Some(&kind)) {
                    Ok(found) if found.is_empty() => {
                        say(&bot, format!("no {kind} within {radius} blocks"));
                    }
                    Ok(found) => {
                        let nearest: Vec<String> = found
                            .iter()
                            .take(5)
                            .map(|block| format!("{} {} {}", block.pos.x, block.pos.y, block.pos.z))
                            .collect();
                        say(&bot, format!(
                            "{} {kind} within {radius} · nearest {}",
                            found.len(),
                            nearest.join(" | ")
                        ));
                    }
                    Err(error) => say(&bot, format!("blocks failed: {error}")),
                }
            });
        }
        _ if message.starts_with('!') => say(bot, format!("unknown command {command}; try !help")),
        _ if !message.is_empty() => say(bot, message),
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

fn stats(bot: &Client) {
    match sense::latest() {
        Some(perception) => say(bot, perception.stats_line()),
        None => say(bot, "perception not sampled yet"),
    }
}

fn inventory(bot: &Client) {
    match sense::latest() {
        Some(perception) => say(bot, perception.inventory_line()),
        None => say(bot, "perception not sampled yet"),
    }
}

fn nearby(bot: &Client) {
    match sense::latest() {
        Some(perception) => say(bot, perception.nearby_line()),
        None => say(bot, "perception not sampled yet"),
    }
}

fn sense_debug(bot: &Client) {
    let Some(perception) = sense::latest() else {
        say(bot, "perception not sampled yet");
        return;
    };
    say(bot, format!(
        "{:.1} Hz · seq {} · sample age {} ms · {} nearby",
        sense::rate_hz(),
        perception.seq,
        perception.sampled_at.elapsed().as_millis(),
        perception.nearby.len()
    ));
}
