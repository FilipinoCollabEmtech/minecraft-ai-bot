//! Chests: moving items between the bot and a container.
//!
//! Every chest operation is the same four steps — walk into reach, open, shift
//! click the slots that matter, close — and each one can fail independently, so
//! they are verified rather than assumed. A shift click on a full chest is
//! accepted by the client and dropped by the server, which is why the move is
//! counted from the menu contents afterwards and not from the click.

use azalea::{
    BlockPos, Client,
    inventory::Menu,
    registry::item::ItemStack,
};
use serde_json::{Value, json};

use super::approach;

/// A slot move is confirmed by the server's menu update, which arrives a tick
/// or two after the click.
const CLICK_TICKS: usize = 2;
/// Two passes: one to move, one to catch anything the first missed because the
/// menu was mid-update.
const PASSES: usize = 2;

#[derive(Debug)]
pub struct Moved {
    /// Item counts that left the source, by short registry name.
    pub items: Vec<(String, u32)>,
    /// Short registry names that were meant to move but did not.
    pub stuck: Vec<String>,
}

/// Short registry name of an item stack.
pub fn short_name(stack: &ItemStack) -> &'static str {
    stack.kind().to_str().trim_start_matches("minecraft:")
}

/// Whether `stack` matches any of `kinds` (short names, no namespace).
fn matches_any(stack: &ItemStack, kinds: &[&str]) -> bool {
    let name = short_name(stack);
    stack.is_present() && kinds.contains(&name)
}

/// Deposit every stack in the player inventory whose name is in `kinds` into
/// the chest at `chest`.
pub async fn store(
    bot: &Client,
    chest: BlockPos,
    kinds: &[&str],
) -> Result<Moved, String> {
    approach::to(bot, chest).await?;
    let handle = bot
        .open_container_at(chest)
        .await
        .map_err(|error| format!("open {chest}: {error}"))?
        .ok_or_else(|| format!("{chest} did not open (not a container, or out of reach)"))?;

    let result = store_open(bot, &handle, kinds).await;
    close(bot, handle).await;
    result
}

async fn store_open(
    bot: &Client,
    handle: &azalea::container::ContainerHandle,
    kinds: &[&str],
) -> Result<Moved, String> {
    let before = player_counts(&current_menu(handle)?, kinds);

    for _ in 0..PASSES {
        let menu = current_menu(handle)?;
        let player = menu.player_slots_range();
        let slots = menu.slots();

        let mut clicked = false;
        for index in player {
            let Some(stack) = slots.get(index) else {
                continue;
            };
            if !matches_any(stack, kinds) {
                continue;
            }
            handle.shift_click(index);
            bot.wait_ticks(CLICK_TICKS).await;
            clicked = true;
        }

        if !clicked {
            break;
        }
    }

    // Count what left, not what was clicked. A shift click into a full chest is
    // accepted by the client and dropped by the server.
    let after = player_counts(&current_menu(handle)?, kinds);

    let items: Vec<(String, u32)> = before
        .iter()
        .map(|(name, count)| {
            let left = after
                .iter()
                .find(|(known, _)| known == name)
                .map(|(_, left)| *left)
                .unwrap_or(0);
            (name.clone(), count.saturating_sub(left))
        })
        .filter(|(_, moved)| *moved > 0)
        .collect();

    let stuck: Vec<String> = after
        .into_iter()
        .filter(|(_, left)| *left > 0)
        .map(|(name, _)| name)
        .collect();

    Ok(Moved { items, stuck })
}

/// Close the container and let the server's menu update land.
///
/// Leaving it open is not cosmetic: the next `open_container_at` is refused
/// while a window is open, and the hotbar/inventory helpers read a menu that
/// still belongs to the chest until the player menu is restored.
async fn close(bot: &Client, handle: azalea::container::ContainerHandle) {
    handle.close();
    bot.wait_ticks(CLICK_TICKS).await;
}

/// Read what a container holds, without clicking a single slot.
///
/// Opening is the only way a client can see another inventory, so this is a
/// read-only exception to the "open, move, close" flow above: open, copy the
/// menu's container half, close. The caller must make sure the bot is not in a
/// job or walking first — see the `/container` handler.
pub async fn read(bot: &Client, chest: BlockPos) -> Result<Value, String> {
    let handle = bot
        .open_container_at(chest)
        .await
        .map_err(|error| format!("open {chest}: {error}"))?
        .ok_or_else(|| format!("{chest} did not open (not a container, or out of reach)"))?;

    let result = read_open(&handle);
    close(bot, handle).await;
    result
}

fn read_open(handle: &azalea::container::ContainerHandle) -> Result<Value, String> {
    if handle.id() == 0 {
        return Err("the player inventory opened, not a container".to_owned());
    }
    let menu = current_menu(handle)?;
    let player = menu.player_slots_range();
    // Azalea puts the container's own slots first and the player's 36 after
    // them, so the range's start is the container size.
    let container_end = *player.start();
    let slots = menu.slots();
    let mut items = Vec::new();
    for index in 0..container_end {
        let Some(stack) = slots.get(index) else {
            continue;
        };
        if !stack.is_present() {
            continue;
        }
        items.push(json!({
            "slot": index,
            "item": stack.kind().to_str(),
            "count": stack.count().max(0) as u32,
        }));
    }
    Ok(json!({
        "size": container_end,
        "slots": items,
    }))
}

/// Item counts in the player's part of an open menu, for the kinds asked about.
fn player_counts(menu: &Menu, kinds: &[&str]) -> Vec<(String, u32)> {
    let player = menu.player_slots_range();
    let slots = menu.slots();
    let mut counts: Vec<(String, u32)> = Vec::new();
    for index in player {
        let Some(stack) = slots.get(index) else {
            continue;
        };
        if !matches_any(stack, kinds) {
            continue;
        }
        let name = short_name(stack);
        let count = stack.count().max(0) as u32;
        match counts.iter_mut().find(|(known, _)| known == name) {
            Some((_, total)) => *total += count,
            None => counts.push((name.to_owned(), count)),
        }
    }
    counts
}

/// Withdraw up to `want` of `kind` (short name) from the chest at `chest`,
/// returning how many actually arrived.
pub async fn take(
    bot: &Client,
    chest: BlockPos,
    kind: &str,
    want: u32,
) -> Result<u32, String> {
    if want == 0 {
        return Ok(0);
    }
    approach::to(bot, chest).await?;
    let handle = bot
        .open_container_at(chest)
        .await
        .map_err(|error| format!("open {chest}: {error}"))?
        .ok_or_else(|| format!("{chest} did not open (not a container, or out of reach)"))?;

    let result = take_open(bot, &handle, kind, want).await;
    close(bot, handle).await;
    result
}

async fn take_open(
    bot: &Client,
    handle: &azalea::container::ContainerHandle,
    kind: &str,
    want: u32,
) -> Result<u32, String> {
    let before = count_in_player(handle, kind)?;
    // One shift click moves a whole stack, so the click count is a stack count,
    // not an item count. The cap is a bound on the loop, not a target.
    for _ in 0..8 {
        let menu = current_menu(handle)?;
        let player = menu.player_slots_range();
        let container_end = *player.start();
        let slots = menu.slots();

        let Some(index) = (0..container_end).find(|index| {
            slots
                .get(*index)
                .is_some_and(|stack| stack.is_present() && short_name(stack) == kind)
        }) else {
            break;
        };

        handle.shift_click(index);
        bot.wait_ticks(CLICK_TICKS).await;

        if count_in_player(handle, kind)?.saturating_sub(before) >= want {
            break;
        }
    }

    Ok(count_in_player(handle, kind)?.saturating_sub(before))
}

/// How many of `kind` (short name) the player is carrying, read from the open
/// container's menu.
fn count_in_player(handle: &azalea::container::ContainerHandle, kind: &str) -> Result<u32, String> {
    let menu = current_menu(handle)?;
    let player = menu.player_slots_range();
    let slots = menu.slots();
    Ok(player
        .filter_map(|index| slots.get(index))
        .filter(|stack| short_name(stack) == kind && stack.is_present())
        .map(|stack| stack.count().max(0) as u32)
        .sum())
}

fn current_menu(handle: &azalea::container::ContainerHandle) -> Result<Menu, String> {
    handle
        .menu()
        .map_err(|error| format!("read container menu: {error}"))?
        .ok_or_else(|| "container closed".to_owned())
}
