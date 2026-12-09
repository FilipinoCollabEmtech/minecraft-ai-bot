use azalea::prelude::*;

use bot::handle;
use config::LaunchConfig;
use sense::SensePlugin;
use telemetry::WorldViewerPlugin;

mod bot;
mod config;
mod control;
mod hands;
mod inventory;
mod jobs;
mod legs;
mod sense;
mod server;
mod task;
mod telemetry;

#[tokio::main]
async fn main() -> AppExit {
    let launch = match LaunchConfig::load() {
        Ok(launch) => launch,
        Err(error) => {
            eprintln!("configuration error: {error}");
            eprintln!("usage: minecraft_ai_bot <server:port> [username]");
            eprintln!("       or set MC_ADDRESS and MC_USERNAME environment variables");
            std::process::exit(2);
        }
    };

    let control_addr = std::env::var("MC_CONTROL")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or_else(|| control::DEFAULT_ADDR.parse().expect("valid default address"));

    tokio::spawn(async move {
        if let Err(error) = control::serve(control_addr).await {
            eprintln!("control API failed to bind {control_addr}: {error}");
        }
    });

    // The viewer for phones and other machines on the network. `MC_LAN=off`
    // keeps the bot off the network entirely, which is the right default when
    // nothing but this machine ever looks.
    match std::env::var("MC_LAN") {
        Ok(value) if matches!(value.trim().to_ascii_lowercase().as_str(), "off" | "0" | "no" | "false") => {
        }
        Ok(value) if !value.trim().is_empty() => {
            let addr = match value.trim().parse() {
                Ok(addr) => addr,
                Err(_) => {
                    eprintln!("MC_LAN={value} is not an address; viewer disabled");
                    default_lan()
                }
            };
            spawn_lan(addr);
        }
        _ => spawn_lan(default_lan()),
    }

    println!(
        "connecting to {} as {} (offline account)",
        launch.address, launch.username
    );

    ClientBuilder::new()
        .add_plugins(WorldViewerPlugin)
        .add_plugins(SensePlugin)
        .add_plugins(server::ServerPlugin)
        .set_handler(handle)
        .start(Account::offline(&launch.username), launch.address)
        .await
}

fn default_lan() -> std::net::SocketAddr {
    control::DEFAULT_LAN_ADDR.parse().expect("valid default LAN address")
}

fn spawn_lan(addr: std::net::SocketAddr) {
    tokio::spawn(async move {
        if let Err(error) = control::serve_lan(addr).await {
            eprintln!("viewer failed to bind {addr}: {error}");
        }
    });
}
