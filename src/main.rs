use std::env;

use azalea::prelude::*;
use eyre::Result;
use world_viewer::WorldViewerPlugin;

mod world_viewer;

/// Server from the operator; overridable by CLI argument or `MC_ADDRESS`.
const DEFAULT_ADDRESS: &str = "stem.acore.qzz.io:25565";

/// Per-bot state. Nothing to store yet, but azalea requires a component.
#[derive(Clone, Component, Default)]
struct State;

#[tokio::main]
async fn main() -> AppExit {
    let (address, username) = match load_config() {
        Ok(config) => config,
        Err(error) => {
            eprintln!("configuration error: {error}");
            eprintln!("usage: minecraft_ai_bot <server:port> [username]");
            eprintln!("       or set MC_ADDRESS and MC_USERNAME environment variables");
            std::process::exit(2);
        }
    };

    println!("connecting to {address} as {username} (offline account)");

    ClientBuilder::new()
        .add_plugins(WorldViewerPlugin)
        .set_handler(handle)
        .start(Account::offline(&username), address)
        .await
}

fn load_config() -> Result<(String, String), String> {
    let mut args = env::args().skip(1);

    let address = args
        .next()
        .or_else(|| env::var("MC_ADDRESS").ok())
        .unwrap_or_else(|| DEFAULT_ADDRESS.to_owned());
    let username = args
        .next()
        .or_else(|| env::var("MC_USERNAME").ok())
        .unwrap_or_else(|| "JaxBot".to_owned());

    if !(1..=16).contains(&username.chars().count()) {
        return Err("username must be 1-16 characters".to_owned());
    }

    Ok((address, username))
}

async fn handle(bot: Client, event: Event, _state: State) -> Result<()> {
    match event {
        Event::Spawn => bot.chat("online. try !help"),
        Event::Chat(packet) => {
            if let (Some(sender), content) = packet.split_sender_and_content()
                && sender != bot.username()
            {
                let message = content.trim();
                if let Some(text) = message.strip_prefix("!echo ") {
                    bot.chat(text);
                } else if message == "!ping" {
                    bot.chat("pong");
                } else if message == "!help" {
                    bot.chat("commands: !ping, !echo <text>, !help (other chat is echoed)");
                } else if !message.is_empty() {
                    bot.chat(message);
                }
            }
        }
        Event::Death(_) => bot.chat("respawning..."),
        Event::Disconnect(reason) => println!("disconnected: {reason:?}"),
        Event::ConnectionFailed(error) => eprintln!("connection failed: {error}"),
        _ => {}
    }

    Ok(())
}
