//! Per-bot state handed to the event handler.

// The `Component` derive expands to `bevy_ecs::...`, so the crate must be in
// scope under that exact name; `azalea::ecs` re-export aliased to `bevy_ecs`.
use azalea::ecs::{self as bevy_ecs, prelude::Component};

/// Per-bot state handed to the event handler.
///
/// Empty until the job runner lands in Phase 4; the handler needs a
/// `Component` today so azalea can store it on the client entity.
#[derive(Clone, Component, Default)]
pub struct State;
