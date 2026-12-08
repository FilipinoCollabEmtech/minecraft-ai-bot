use azalea::prelude::*;

use bot::handle;
use config::LaunchConfig;
use sense::SensePlugin;
use telemetry::WorldViewerPlugin;

mod bot;
mod config;
mod control;
mod hands;
mod jobs;
mod legs;
mod sense;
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

    println!(
        "connecting to {} as {} (offline account)",
        launch.address, launch.username
    );

    ClientBuilder::new()
        .add_plugins(WorldViewerPlugin)
        .add_plugins(SensePlugin)
        .set_handler(handle)
        .start(Account::offline(&launch.username), launch.address)
        .await
}
