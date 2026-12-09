//! The one long-running action the viewer can watch.
//!
//! A `/dig` request returns as soon as the work is queued, because the bot runs
//! on its own tick clock and a request that blocks for twenty seconds cannot
//! drive a progress display. The work therefore reports itself here as it moves,
//! and `/state` carries the result back to the page.
//!
//! The stages are the whole point. "It did not break" was three different bugs
//! wearing one message — the client never started a dig, the server took the dig
//! and refused it, or the server never answered at all. Naming the stage turns
//! that into one line of text on screen, which is worth more than any amount of
//! tracing after the fact.

use std::{
    fmt,
    sync::RwLock,
    time::{Duration, Instant},
};

use azalea::BlockPos;
use serde_json::{Value, json};

/// Where a task is in its own cycle.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    /// Checking that the target exists and can be worked on.
    Plan,
    /// Pathfinding to a tile within reach.
    Walk,
    /// Finding a face the crosshair can land on.
    Aim,
    /// Holding the dig until the client's own progress completes.
    Hold,
    /// Waiting for the server to say the block changed.
    Settle,
    Done,
    Failed,
}

impl Stage {
    pub fn name(self) -> &'static str {
        match self {
            Self::Plan => "plan",
            Self::Walk => "walk",
            Self::Aim => "aim",
            Self::Hold => "hold",
            Self::Settle => "settle",
            Self::Done => "done",
            Self::Failed => "failed",
        }
    }
}

impl fmt::Display for Stage {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.name())
    }
}

pub struct Task {
    pub kind: &'static str,
    pub target: BlockPos,
    pub stage: Stage,
    /// One line of context for the stage: what the ray hit, how far the dig got,
    /// what the server answered.
    pub detail: String,
    pub started: Instant,
    pub finished: bool,
    /// True when the task ended the way it was supposed to.
    pub ok: bool,
    /// How long the task took, once it closed.
    ///
    /// Frozen rather than recomputed: a finished task's clock still runs, and a
    /// viewer that keeps counting makes a two-second dig look like a minute.
    pub took: Option<Duration>,
}

static CURRENT: RwLock<Option<Task>> = RwLock::new(None);

/// Begin a task. Replaces whatever was there: two tasks driving one bot is a
/// state the caller has to prevent, not one this module tries to resolve.
pub fn begin(kind: &'static str, target: BlockPos) {
    let mut slot = CURRENT.write().unwrap_or_else(|poisoned| poisoned.into_inner());
    *slot = Some(Task {
        kind,
        target,
        stage: Stage::Plan,
        detail: String::new(),
        started: Instant::now(),
        finished: false,
        ok: false,
        took: None,
    });
}

/// Move to a new stage. A no-op when no task is running, so the primitives can
/// report unconditionally without knowing whether anyone is watching.
pub fn note(stage: Stage, detail: impl Into<String>) {
    let Ok(mut slot) = CURRENT.write() else {
        return;
    };
    let Some(task) = slot.as_mut() else {
        return;
    };
    if task.finished {
        return;
    }
    task.stage = stage;
    task.detail = detail.into();
}

/// Close the task and record the outcome.
pub fn finish(ok: bool, detail: impl Into<String>) {
    let Ok(mut slot) = CURRENT.write() else {
        return;
    };
    let Some(task) = slot.as_mut() else {
        return;
    };
    task.stage = if ok { Stage::Done } else { Stage::Failed };
    task.detail = detail.into();
    task.ok = ok;
    task.finished = true;
    task.took = Some(task.started.elapsed());
}

/// True while a task is running. Used to refuse a second one.
pub fn active() -> bool {
    CURRENT
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .as_ref()
        .is_some_and(|task| !task.finished)
}

/// The current task for `/state`, or `null`.
pub fn snapshot() -> Value {
    let Ok(slot) = CURRENT.read() else {
        return Value::Null;
    };
    let Some(task) = slot.as_ref() else {
        return Value::Null;
    };
    json!({
        "kind": task.kind,
        "target": { "x": task.target.x, "y": task.target.y, "z": task.target.z },
        "stage": task.stage.name(),
        "detail": task.detail,
        "ok": task.ok,
        "finished": task.finished,
        "elapsed_ms": task.took.unwrap_or_else(|| task.started.elapsed()).as_millis() as u64,
    })
}
