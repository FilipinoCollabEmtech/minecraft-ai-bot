//! Keeps the hosting server awake when the main bot is stopped.
//!
//! The Acore server hibernates with nobody online, which stalls every live
//! test. This is the cheapest client that still counts as a player: it joins,
//! drops its view distance to two chunks so the server stops streaming terrain,
//! and then idles. No sense bus, no chunk exporter, no control API, and the
//! pathfinder plugin is not even loaded.
//!
//! ```text
//! cargo run --release --bin server_joiner
//! cargo run --release --bin server_joiner -- stem.acore.qzz.io:25565 JaxKeeper
//! ```
//!
//! Environment: `MC_ADDRESS`, `MC_KEEPER_USERNAME`.
//!
//! It uses a different username from the main bot on purpose. Two clients with
//! the same name trade the session forever with `duplicate_login`.
//!
//! A motionless client is what every AFK plugin kicks, and a kick puts the
//! server straight back to sleep, so the keeper toggles crouch and jitters its
//! head once a minute. That is two packets, not a tick loop.

use std::{
    env,
    sync::RwLock,
    time::Duration,
};

use azalea::{
    ClientInformation, NoState,
    app::PluginGroup,
    prelude::*,
};

const DEFAULT_ADDRESS: &str = "stem.acore.qzz.io:25565";
const DEFAULT_USERNAME: &str = "JaxKeeper";
/// Two chunks: 25 chunks resident instead of the default eight (289).
const VIEW_DISTANCE: u8 = 2;
/// Wait before retrying when the client gives up entirely, e.g. the server is
/// still booting when the keeper starts.
const RETRY: Duration = Duration::from_secs(10);
/// AFK kick timers are measured in minutes; once a minute is comfortably under
/// every default.
const HEARTBEAT: Duration = Duration::from_secs(60);

/// The live client, if any. The heartbeat reads it rather than capturing one
/// handle, so a reconnect needs no extra bookkeeping.
static CURRENT: RwLock<Option<Client>> = RwLock::new(None);

#[tokio::main]
async fn main() -> AppExit {
    let mut args = env::args().skip(1);
    let address = args
        .next()
        .or_else(|| env::var("MC_ADDRESS").ok())
        .unwrap_or_else(|| DEFAULT_ADDRESS.to_owned());
    let username = args
        .next()
        .or_else(|| env::var("MC_KEEPER_USERNAME").ok())
        .unwrap_or_else(|| DEFAULT_USERNAME.to_owned());

    tokio::spawn(heartbeat());

    loop {
        println!("keeper: joining {address} as {username}");

        let exit = ClientBuilder::new_without_plugins()
            .add_plugins(azalea::DefaultPlugins)
            .add_plugins(
                azalea::bot::DefaultBotPlugins
                    .build()
                    // Nothing here pathfinds; leaving the plugin out keeps the
                    // keeper's ECS world to connection, physics and events.
                    .disable::<azalea::pathfinder::PathfinderPlugin>(),
            )
            .set_handler(handle)
            .start(Account::offline(&username), address.clone())
            .await;

        eprintln!(
            "keeper: client exited ({exit:?}); retrying in {}s",
            RETRY.as_secs()
        );
        tokio::time::sleep(RETRY).await;
    }
}

async fn handle(bot: Client, event: Event, _state: NoState) -> eyre::Result<()> {
    match event {
        Event::Spawn => {
            bot.set_client_information(ClientInformation {
                view_distance: VIEW_DISTANCE,
                ..Default::default()
            })?;
            *CURRENT
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(bot.clone());
            println!(
                "keeper: online as {} with view distance {VIEW_DISTANCE}",
                bot.username()
            );
        }
        Event::Disconnect(reason) => {
            *CURRENT
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
            println!("keeper: disconnected: {reason:?}");
        }
        Event::Death(message) => println!("keeper: died ({message:?}); respawning"),
        Event::ConnectionFailed(error) => eprintln!("keeper: connection failed: {error}"),
        _ => {}
    }

    Ok(())
}

/// Alternate crouch and a half-degree head turn every minute. Both are player
/// actions the server forwards, which is what an AFK timer watches.
async fn heartbeat() {
    let mut crouched = false;
    let mut yaw = 0.0f32;

    loop {
        tokio::time::sleep(HEARTBEAT).await;

        let bot = CURRENT
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let Some(bot) = bot else {
            continue;
        };

        crouched = !crouched;
        let _ = bot.set_crouching(crouched);

        yaw = if yaw > 0.0 { -0.5 } else { 0.5 };
        let _ = bot.set_direction(yaw, 0.0);
    }
}
