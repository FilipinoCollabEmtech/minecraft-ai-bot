//! Jobs: a saved, named work order the bot runs unattended.
//!
//! A job is a target description, not a script. The viewer writes these to
//! `config/jobs.json`; the runner reads them, executes the skill, and reports a
//! summary. Nothing here decides *how* to farm — that is the skill's business —
//! so adding a skill means adding a variant and a module, not touching the
//! command surface.

pub mod woodcutter;

use std::{
    fs,
    path::Path,
    sync::{
        LazyLock, RwLock,
        atomic::{AtomicBool, Ordering},
    },
};

use azalea::{Client, core::position::BlockPos};
use serde::Deserialize;

/// Where the viewer saves. Kept out of git: it describes one world's farm, not
/// the code that runs it.
pub const JOBS_PATH: &str = "config/jobs.json";

/// Set by `!stop` and by the API; every skill loop checks it between steps.
static STOP: AtomicBool = AtomicBool::new(false);
/// Id of the job currently running, for `!jobs` and the API.
static RUNNING: LazyLock<RwLock<Option<String>>> = LazyLock::new(|| RwLock::new(None));

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Skill {
    Woodcutter,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Area {
    pub min: [i32; 3],
    pub max: [i32; 3],
}

impl Area {
    pub fn contains(&self, pos: BlockPos) -> bool {
        (self.min[0]..=self.max[0]).contains(&pos.x)
            && (self.min[1]..=self.max[1]).contains(&pos.y)
            && (self.min[2]..=self.max[2]).contains(&pos.z)
    }

    pub fn volume(&self) -> i64 {
        let side = |a: i32, b: i32| (b - a).unsigned_abs() as i64 + 1;
        side(self.min[0], self.max[0])
            * side(self.min[1], self.max[1])
            * side(self.min[2], self.max[2])
    }
}

#[derive(Debug, Clone, Copy, Deserialize, Default)]
pub struct Chests {
    pub necessities: Option<[i32; 3]>,
    pub dropoff: Option<[i32; 3]>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Limits {
    /// Stop after this many harvest cycles. `0` means run until stopped.
    #[serde(default)]
    pub max_trees: u32,
    /// Withdraw this many saplings at a time from the necessities chest.
    #[serde(default = "default_sapling_batch")]
    pub sapling_batch: u32,
    /// Deposit once this many inventory slots are occupied; 36 is full.
    #[serde(default = "default_deposit_at")]
    pub deposit_at_slots: usize,
}

fn default_sapling_batch() -> u32 {
    16
}

fn default_deposit_at() -> usize {
    28
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_trees: 0,
            sapling_batch: default_sapling_batch(),
            deposit_at_slots: default_deposit_at(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct JobSpec {
    pub id: String,
    pub skill: Skill,
    #[serde(default = "yes")]
    pub enabled: bool,
    /// The whole farm: used to reject spots and trees outside the job.
    #[serde(default)]
    pub sapling_area: Option<Area>,
    /// Dirt blocks a sapling goes on top of.
    #[serde(default)]
    pub sapling_spots: Vec<[i32; 3]>,
    #[serde(default)]
    pub chests: Chests,
    #[serde(default)]
    pub limits: Limits,
}

fn yes() -> bool {
    true
}

impl JobSpec {
    pub fn spots(&self) -> Vec<BlockPos> {
        self.sapling_spots
            .iter()
            .map(|[x, y, z]| BlockPos::new(*x, *y, *z))
            .collect()
    }

    pub fn necessities(&self) -> Option<BlockPos> {
        self.chests
            .necessities
            .map(|[x, y, z]| BlockPos::new(x, y, z))
    }

    pub fn dropoff(&self) -> Option<BlockPos> {
        self.chests
            .dropoff
            .map(|[x, y, z]| BlockPos::new(x, y, z))
    }

    /// Problems that make the job unrunnable. Reported before anything moves.
    pub fn validate(&self) -> Vec<String> {
        let mut problems = Vec::new();
        if self.sapling_spots.is_empty() {
            problems.push("no sapling_spots: the job has nowhere to plant".to_owned());
        }
        if let Some(area) = self.sapling_area {
            if area.volume() > 1_000_000 {
                problems.push(format!(
                    "sapling_area is {} blocks; that is not a farm",
                    area.volume()
                ));
            }
            for spot in self.spots() {
                if !area.contains(spot) {
                    problems.push(format!("sapling spot {spot} is outside sapling_area"));
                }
            }
        }
        problems
    }
}

#[derive(Debug, Deserialize)]
pub struct JobsFile {
    #[serde(default)]
    pub jobs: Vec<JobSpec>,
}

/// Read `config/jobs.json`. A missing file is not an error: the bot runs
/// without jobs until the viewer saves one.
pub fn load() -> Result<Vec<JobSpec>, String> {
    load_from(Path::new(JOBS_PATH))
}

pub fn load_from(path: &Path) -> Result<Vec<JobSpec>, String> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("read {}: {error}", path.display())),
    };
    if text.trim().is_empty() {
        return Ok(Vec::new());
    }
    let file: JobsFile =
        serde_json::from_str(&text).map_err(|error| format!("{}: {error}", path.display()))?;
    Ok(file.jobs)
}

pub fn find(id: &str) -> Result<Option<JobSpec>, String> {
    Ok(load()?.into_iter().find(|job| job.id == id))
}

pub fn running() -> Option<String> {
    RUNNING.read().ok().and_then(|slot| slot.clone())
}

/// Ask the running job to stop. Idempotent: stopping nothing is not an error.
pub fn stop() {
    STOP.store(true, Ordering::SeqCst);
    crate::legs::cancel();
}

fn idle() {
    STOP.store(false, Ordering::SeqCst);
}

/// Start `id` on a background task. Fails if another job is already running, if
/// the job does not exist, or if it is disabled.
pub fn start(bot: &Client, id: &str) -> Result<(), String> {
    if running().is_some() {
        return Err(format!(
            "{} is already running; !stop it first",
            running().unwrap_or_default()
        ));
    }

    let spec = find(id)?.ok_or_else(|| format!("no job {id} in {JOBS_PATH}"))?;
    if !spec.enabled {
        return Err(format!("job {id} is disabled"));
    }
    if !crate::sense::online() {
        // After a gap the bot is usually mid-login, not broken. The session
        // lives server-side for a while, so the reconnect takes tens of seconds
        // and the first command lands in that window often enough to matter.
        return Err("bot is still joining the world; try again in a few seconds".to_owned());
    }
    let problems = spec.validate();
    if !problems.is_empty() {
        return Err(format!("job {id}: {}", problems.join("; ")));
    }

    idle();
    if let Ok(mut slot) = RUNNING.write() {
        *slot = Some(spec.id.clone());
    }

    let bot = bot.clone();
    tokio::spawn(async move {
        let summary = match spec.skill {
            Skill::Woodcutter => woodcutter::run(&bot, &spec, &STOP).await,
        };

        let line = match summary {
            Ok(summary) => format!("job {} finished: {}", spec.id, summary.line()),
            Err(error) => format!("job {} failed: {error}", spec.id),
        };
        // One line per run, so it is safe in chat whoever started the job: a
        // player watching in game sees the job end, and the stdout copy is what
        // the API path reads.
        crate::bot::say(&bot, crate::bot::Source::Chat, line);

        if let Ok(mut slot) = RUNNING.write() {
            *slot = None;
        }
        STOP.store(false, Ordering::SeqCst);
    });

    Ok(())
}
