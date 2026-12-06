//! Launch configuration: where to connect and what to call ourselves.

use std::env;

pub const DEFAULT_ADDRESS: &str = "stem.acore.qzz.io:25565";
pub const DEFAULT_USERNAME: &str = "JaxBot";

pub struct LaunchConfig {
    pub address: String,
    pub username: String,
}

impl LaunchConfig {
    /// argv beats environment beats defaults.
    ///
    /// The username is length-checked here because a server kick for an
    /// out-of-range name is opaque and otherwise only shows up as a disconnect.
    pub fn load() -> Result<Self, String> {
        let mut args = env::args().skip(1);

        let address = args
            .next()
            .or_else(|| env::var("MC_ADDRESS").ok())
            .unwrap_or_else(|| DEFAULT_ADDRESS.to_owned());
        let username = args
            .next()
            .or_else(|| env::var("MC_USERNAME").ok())
            .unwrap_or_else(|| DEFAULT_USERNAME.to_owned());

        if !(1..=16).contains(&username.chars().count()) {
            return Err("username must be 1-16 characters".to_owned());
        }

        Ok(Self { address, username })
    }
}
