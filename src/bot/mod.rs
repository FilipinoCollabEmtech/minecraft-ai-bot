//! Per-bot behaviour: the state carried on the client entity, the chat command
//! router, and the straight-line movement test.

mod chat;
mod state;
mod walk;

pub use chat::{dispatch, handle, say, Source};
pub use state::State;
