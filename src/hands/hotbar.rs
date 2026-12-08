//! Moving an item from the main inventory into the hotbar.
//!
//! Placement and tool selection both read the hotbar only, because that is what
//! the game lets you hold. Anything withdrawn from a chest lands in the main
//! inventory, so without this step a bot with 64 saplings in its pocket reports
//! "no oak_sapling in the hotbar" and stops.
//!
//! A shift click from the main inventory sends the stack to the hotbar in
//! vanilla, and the player inventory is window id 0, so no container needs to be
//! open.

use std::time::Duration;

use azalea::{
    Client, container::ContainerHandleRef, entity::inventory::Inventory,
    registry::item::ItemStack,
};

use super::{bare, place};

/// A shift click is a server round trip plus a menu update.
const SETTLE: Duration = Duration::from_millis(120);

/// Make `item` the selected hotbar slot, moving it up from the main inventory if
/// that is where it is.
pub async fn ensure(bot: &Client, item: &str) -> Result<u8, String> {
    if let Ok(slot) = place::select_hotbar(bot, item) {
        return Ok(slot);
    }

    // The ECS read guard must not live across the await: the game tick needs the
    // write lock, and a guard parked in a future stalls the whole client.
    let index = {
        let inventory = bot
            .component::<Inventory>()
            .map_err(|error| format!("no inventory: {error}"))?;
        let menu = &inventory.inventory_menu;
        let slots = menu.slots();
        let player = menu.player_slots_range();
        let hotbar = menu.hotbar_slots_range();

        player.clone().find(|index| {
            if hotbar.contains(index) {
                return false;
            }
            match slots.get(*index) {
                Some(ItemStack::Present(data)) => {
                    data.count > 0 && bare(data.kind.to_str()) == bare(item)
                }
                _ => false,
            }
        })
    };

    let Some(index) = index else {
        return Err(format!("no {item} in the inventory"));
    };

    ContainerHandleRef::new(0, bot.clone()).shift_click(index);

    // The menu update arrives a tick or two after the click; selecting before
    // it lands reports "not in the hotbar" even though the move is on its way.
    for _ in 0..6 {
        tokio::time::sleep(SETTLE).await;
        if let Ok(slot) = place::select_hotbar(bot, item) {
            return Ok(slot);
        }
    }
    Err(format!("moved {item} but it did not reach the hotbar"))
}

/// [`ensure`] for the first item in `items` the inventory actually has.
pub async fn ensure_any(bot: &Client, items: &[&str]) -> Result<(u8, String), String> {
    for item in items {
        if let Ok(slot) = ensure(bot, item).await {
            return Ok((slot, (*item).to_owned()));
        }
    }
    Err(format!("none of {} in the inventory", items.join(", ")))
}
