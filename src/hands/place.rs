//! Placing a block against a face, verified.
//!
//! A placement is a right-click on a support block with the right face. The
//! sapling case is the reason this is face-specific: a sapling placed on the
//! side of dirt lands on the neighbouring block and dies, so "click the dirt"
//! is not enough — the hit direction has to be `Up`. The bot aims just inside
//! the face so the ray enters through it, then checks the crosshair reports
//! that exact block and direction before clicking.

use azalea::{BlockPos, Client, core::direction::Direction};

use super::{bare, block_id, crosshair, is_air, mine::REACH, reach_to};
use crate::server;

const AIM_TICKS: usize = 3;
/// A placement is confirmed by the next few ticks of block updates.
const CONFIRM_TICKS: usize = 20;

#[derive(Debug)]
pub struct Placed {
    pub pos: BlockPos,
    pub item: String,
}

/// Right-click the `face` of `support` while holding `item`.
pub async fn on_face(
    bot: &Client,
    support: BlockPos,
    face: Direction,
    item: &str,
) -> Result<Placed, String> {
    let target = support + face.normal();

    let existing = block_id(bot, target);
    if !is_air(&existing) {
        return Err(format!("{target} is occupied by {existing}"));
    }
    let reach = reach_to(bot, target)?;
    if reach > REACH + 0.5 {
        return Err(format!("{target} is {reach:.1}m away"));
    }

    // The service picks the item up from wherever it is and holds it; a
    // placement with an empty hand is refused here rather than by the server.
    crate::inventory::hold(bot, item).await?;

    // The same point the miner aims at: just inside the face, nudged toward the
    // eye so the client's raycast enters through this face instead of running
    // along the boundary into the column beside it. Aiming at the block centre,
    // as this used to, put the point almost half a block inside and the ray
    // entered a neighbour's top face — the crosshair then reported a block the
    // caller never asked about.
    let eye = bot.entity().eye_position().unwrap_or_else(|_| support.center());
    let aim = super::mine::aim_point(support, face, eye);

    // The pick result follows the rotation, and `look_at` is applied by an event
    // on a later tick, so one check can read the previous rotation. Ask again
    // over several ticks, re-issuing the look, and name what the crosshair
    // actually found when it still misses.
    let mut hit = None;
    let mut aimed = false;
    for attempt in 0..AIM_TICKS {
        if attempt > 0 {
            bot.look_at(aim);
            bot.wait_ticks(1).await;
        }
        bot.wait_ticks(1).await;
        hit = crosshair(bot);
        if hit
            .as_ref()
            .is_some_and(|hit| hit.block_pos == support && hit.direction == face)
        {
            aimed = true;
            break;
        }
    }
    if !aimed {
        let seen = hit
            .map(|hit| format!("{hit:?}"))
            .unwrap_or_else(|| "nothing".to_owned());
        return Err(format!(
            "crosshair is on {seen}, not the {face:?} face of {support} (eye {eye:?}, aim {aim:?})"
        ));
    }

    let mark = server::sequence();
    bot.block_interact(support);

    // The prediction is not proof: a refused placement predicts the block too.
    // The server's own block update is.
    for _ in 0..CONFIRM_TICKS {
        bot.wait_ticks(1).await;
        if let Some(update) = server::since(target, mark) {
            if is_air(&update.id) {
                return Err(format!("placing {item} against {support} was refused"));
            }
            if bare(&update.id) != bare(item) {
                return Err(format!("{target} holds {}, expected {item}", update.id));
            }
            return Ok(Placed {
                pos: target,
                item: update.id,
            });
        }
    }

    Err(format!(
        "placing {item} against {support} was not confirmed by the server"
    ))
}
