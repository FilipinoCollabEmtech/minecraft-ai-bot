//! Chat command router. Everything the bot can be told to do is dispatched
//! from here; the handler itself stays a pure match so later phases can hand
//! work to the job runner instead of doing it inline.

use azalea::{BlockPos, Client, WalkDirection, core::position::Vec3, prelude::*};
use eyre::Result;

use super::{State, walk};
use crate::{legs, sense};

pub async fn handle(bot: Client, event: Event, _state: State) -> Result<()> {
    match event {
        Event::Spawn => bot.chat("online. try !help"),
        Event::Chat(packet) => {
            let (sender, content) = packet.split_sender_and_content();
            if sender.as_deref() == Some(bot.username().as_str()) {
                return Ok(());
            }
            dispatch(&bot, content.trim()).await;
        }
        Event::Death(_) => bot.chat("respawning..."),
        Event::Disconnect(reason) => println!("disconnected: {reason:?}"),
        Event::ConnectionFailed(error) => eprintln!("connection failed: {error}"),
        _ => {}
    }

    Ok(())
}

async fn dispatch(bot: &Client, message: &str) {
    if let Some(rest) = message.strip_prefix("!echo ") {
        bot.chat(rest);
        return;
    }

    let mut words = message.split_whitespace();
    let command = words.next().unwrap_or_default();

    match command {
        "!ping" => bot.chat("pong"),
        "!help" => bot.chat(
            "!stats · !inv · !near · !look <x y z> · !walk <blocks> · !goto <x y z> · !stop · !debug sense",
        ),
        "!stats" => stats(bot),
        "!inv" => inventory(bot),
        "!near" => nearby(bot),
        "!look" => {
            let coords: Vec<f64> = words.filter_map(|word| word.parse().ok()).collect();
            if coords.len() != 3 {
                bot.chat("usage: !look <x> <y> <z>");
                return;
            }
            let target = Vec3::new(coords[0], coords[1], coords[2]);
            bot.look_at(target);
            bot.chat(format!("looking at {:.1} {:.1} {:.1}", coords[0], coords[1], coords[2]));
        }
        "!walk" => {
            let distance: f64 = words.next().and_then(|word| word.parse().ok()).unwrap_or(0.0);
            if !(0.5..=64.0).contains(&distance) {
                bot.chat("usage: !walk <0.5-64 blocks>");
                return;
            }
            if legs::is_busy() {
                bot.chat("already pathfinding; !stop first");
                return;
            }
            let bot = bot.clone();
            tokio::spawn(async move {
                match walk::walk_straight(bot.clone(), distance).await {
                    Ok(report) => {
                        let note = if report.stalled { " (stalled)" } else { "" };
                        bot.chat(format!(
                            "walked {:.1}/{:.1} blocks in {:.1}s{note}",
                            report.travelled,
                            report.requested,
                            report.elapsed.as_secs_f64()
                        ));
                    }
                    Err(error) => bot.chat(format!("walk failed: {error}")),
                }
            });
        }
        "!goto" => {
            let coords: Vec<f64> = words.filter_map(|word| word.parse().ok()).collect();
            if coords.len() != 3 {
                bot.chat("usage: !goto <x> <y> <z>");
                return;
            }
            let goal = BlockPos::new(
                coords[0].floor() as i32,
                coords[1].floor() as i32,
                coords[2].floor() as i32,
            );
            let bot = bot.clone();
            tokio::spawn(async move {
                match legs::goto_chained(&bot, goal).await {
                    Ok(report) => bot.chat(format!(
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
                    Err(error) => bot.chat(format!("goto failed: {error}")),
                }
            });
        }
        "!stop" => {
            legs::cancel();
            bot.force_stop_pathfinding();
            bot.walk(WalkDirection::None);
            bot.chat("stopped");
        }
        "!debug" => match words.next() {
            Some("sense") => sense_debug(bot),
            _ => bot.chat("usage: !debug sense"),
        },
        _ if message.starts_with('!') => bot.chat(format!("unknown command {command}; try !help")),
        _ if !message.is_empty() => bot.chat(message),
        _ => {}
    }
}

fn stats(bot: &Client) {
    match sense::latest() {
        Some(perception) => bot.chat(perception.stats_line()),
        None => bot.chat("perception not sampled yet"),
    }
}

fn inventory(bot: &Client) {
    match sense::latest() {
        Some(perception) => bot.chat(perception.inventory_line()),
        None => bot.chat("perception not sampled yet"),
    }
}

fn nearby(bot: &Client) {
    match sense::latest() {
        Some(perception) => bot.chat(perception.nearby_line()),
        None => bot.chat("perception not sampled yet"),
    }
}

fn sense_debug(bot: &Client) {
    let Some(perception) = sense::latest() else {
        bot.chat("perception not sampled yet");
        return;
    };
    bot.chat(format!(
        "{:.1} Hz · seq {} · sample age {} ms · {} nearby",
        sense::rate_hz(),
        perception.seq,
        perception.sampled_at.elapsed().as_millis(),
        perception.nearby.len()
    ));
}
