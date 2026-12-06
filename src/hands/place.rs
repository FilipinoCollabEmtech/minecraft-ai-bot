//! Placing a block against a face, verified.
//!
//! A placement is a right-click on a support block with the right face. The
//! sapling case is the reason this is face-specific: a sapling placed on the
//! side of dirt lands on the neighbouring block and dies, so "click the dirt"
//! is not enough — the hit direction has to be `Up`. The bot aims just inside
//! the face so the ray enters through it, then checks the crosshair reports
//! that exact block and direction before clicking.

use azalea::{
    BlockPos, Client,
    core::direction::Direction,
    registry::item::ItemStack,
};

use super::{block_id, crosshair, is_air, mine::REACH, reach_to};

const AIM_TICKS: usize = 3;
/// How far in front of the face centre to aim, in blocks. Enough that the ray
/// crosses the face rather than skimming its edge.
const FACE_INSET: f64 = 0.05;
/// A placement is confirmed by the next few ticks of block updates.
const CONFIRM_TICKS: usize = 4;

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

    select_hotbar(bot, item)?;

    let aim = support.center() + face.normal_vec3() * FACE_INSET;
    bot.look_at(aim);
    bot.wait_ticks(AIM_TICKS).await;

    let aimed =
        crosshair(bot).is_some_and(|hit| hit.block_pos == support && hit.direction == face);
    if !aimed {
        return Err(format!("crosshair is not on the {face:?} face of {support}"));
    }

    bot.block_interact(support);
    bot.wait_ticks(CONFIRM_TICKS).await;

    let after = block_id(bot, target);
    if is_air(&after) {
        return Err(format!("placing {item} against {support} left {target} empty"));
    }
    if after != item {
        return Err(format!("{target} holds {after}, expected {item}"));
    }

    Ok(Placed {
        pos: target,
        item: after,
    })
}

/// Put `item` in the main hand, if it is anywhere in the hotbar.
///
/// Items in the main inventory are not swapped in yet; the caller gets a clear
/// error instead of a silent failure.
pub fn select_hotbar(bot: &Client, item: &str) -> Result<u8, String> {
    let inventory = bot
        .component::<azalea::entity::inventory::Inventory>()
        .map_err(|error| format!("no inventory: {error}"))?;
    let menu = &inventory.inventory_menu;
    let slots = menu.slots();
    let range = menu.hotbar_slots_range();
    let first = *range.start();

    for (offset, stack) in slots[range].iter().enumerate() {
        if let ItemStack::Present(data) = stack
            && data.count > 0
            && data.kind.to_str() == item
        {
            let hotbar = (first + offset) as u8;
            bot.set_selected_hotbar_slot(hotbar);
            return Ok(hotbar);
        }
    }

    Err(format!("no {item} in the hotbar"))
}
