use azalea::prelude::*;

use bot::handle;
use config::LaunchConfig;
use sense::SensePlugin;
use telemetry::WorldViewerPlugin;

mod bot;
mod config;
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
