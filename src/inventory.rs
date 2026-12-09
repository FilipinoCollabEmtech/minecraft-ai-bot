//! Inventory: what the bot carries, and moving it the way a player would.
//!
//! Every mutation here is a container click against the open menu — pickup,
//! swap — and every one is verified against the menu the server sends back.
//! Nothing edits `Inventory` directly: a client that rewrites its own copy of
//! the menu disagrees with the server one click later, and the correction it
//! gets back is a silent item loss in the middle of a job.
//!
//! Slot numbers are player-menu numbers, the vanilla `InventoryMenu` layout:
//! `0` craft result, `1..=4` craft grid, `5..=8` armour (head, chest, legs,
//! feet), `9..=35` main inventory, `36..=44` hotbar, `45` offhand. Functions
//! that click translate to the open window's numbering themselves, so a chest
//! can be open while the player side is still addressable.
//!
//! Reading is separated from acting on purpose. `hotbar`, `held`, `count` and
//! `at` take the ECS read lock, clone what they need and return — holding that
//! guard across an `await` stalls the whole client. The `async` functions are
//! the ones that wait for a server round trip.

use azalea::{
    Client,
    container::ContainerHandleRef,
    entity::inventory::Inventory,
    inventory::{
        Menu,
        operations::{PickupClick, SwapClick},
    },
    registry::item::{ItemStack, components},
};

/// Armour slots, in menu order.
pub const HEAD: usize = 5;
pub const CHEST: usize = 6;
pub const LEGS: usize = 7;
pub const FEET: usize = 8;
/// First and last slot of the 27-slot main inventory above the hotbar.
pub const MAIN_FIRST: usize = 9;
pub const MAIN_LAST: usize = 35;
/// First hotbar slot. Menu index `HOTBAR_FIRST + i` is hotbar slot `i`.
pub const HOTBAR_FIRST: usize = 36;
/// Offhand slot.
pub const OFFHAND: usize = 45;

/// How many ticks a click gets to show up in the server's menu. A round trip is
/// two ticks on a good day; Paper sends the corrected menu at the end of the
/// tick it processed the click.
const CLICK_TICKS: usize = 12;

/// Food the farm will eat, best first: what a stocked necessities chest holds,
/// then what the trees themselves drop. Shared by the woodcutter and `!eat` so
/// the diagnostic eats exactly what the job would.
pub const FOODS: [&str; 4] = ["cooked_beef", "cooked_porkchop", "bread", "apple"];

/// Hunger a meal is aiming for: past the regeneration threshold at 18, so one
/// stop in the middle of a tree buys many trees of healing.
pub const EAT_TO: u32 = 19;

/// What holding an item cost.
#[derive(Debug)]
pub struct Held {
    /// Hotbar index, 0..=8.
    pub slot: u8,
    /// Short registry name, no namespace.
    pub item: String,
    /// What the slot held before, when the move displaced something.
    pub displaced: Option<String>,
}

/// An equipment slot [`equip`] can fill.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Equip {
    Head,
    Chest,
    Legs,
    Feet,
    Offhand,
}

impl Equip {
    pub fn parse(word: &str) -> Option<Self> {
        match word {
            "head" | "helmet" => Some(Self::Head),
            "chest" | "chestplate" => Some(Self::Chest),
            "legs" | "leggings" => Some(Self::Legs),
            "feet" | "boots" => Some(Self::Feet),
            "offhand" => Some(Self::Offhand),
            _ => None,
        }
    }

    /// The slot number in the player menu.
    pub fn slot(self) -> usize {
        match self {
            Self::Head => HEAD,
            Self::Chest => CHEST,
            Self::Legs => LEGS,
            Self::Feet => FEET,
            Self::Offhand => OFFHAND,
        }
    }
}

fn bare(id: &str) -> &str {
    id.trim_start_matches("minecraft:")
}

/// Short registry name of a stack, or `None` when the slot is empty.
fn name_of(stack: &ItemStack) -> Option<String> {
    stack
        .as_present()
        .map(|data| bare(data.kind.to_str()).to_owned())
}

/// The player's own inventory menu.
///
/// Kept separate from the active menu: a chest open in the world does not change
/// what the player is carrying, only where the player's 36 slots sit in the
/// window.
fn player_menu(bot: &Client) -> Result<Menu, String> {
    let inventory = bot
        .component::<Inventory>()
        .map_err(|error| format!("no inventory: {error}"))?;
    Ok((*inventory.inventory_menu).clone())
}

/// The id of the window the bot has open: 0 for its own inventory.
pub fn window(bot: &Client) -> Result<i32, String> {
    let inventory = bot
        .component::<Inventory>()
        .map_err(|error| format!("no inventory: {error}"))?;
    Ok(inventory.id)
}

/// Short name in a player-menu slot, or `None` when it is empty.
pub fn at(bot: &Client, slot: usize) -> Result<Option<String>, String> {
    Ok(player_menu(bot)?.slot(slot).and_then(name_of))
}

/// How many of `item` the bot carries, over the whole player menu.
pub fn count(bot: &Client, item: &str) -> Result<i32, String> {
    let item = bare(item);
    Ok(player_menu(bot)?
        .slots()
        .iter()
        .filter(|stack| name_of(stack).as_deref() == Some(item))
        .map(|stack| stack.count())
        .sum())
}

/// The nine hotbar stacks, in hotbar order.
pub fn hotbar(bot: &Client) -> Result<Vec<ItemStack>, String> {
    let menu = player_menu(bot)?;
    Ok(menu.slots()[menu.hotbar_slots_range()].to_vec())
}

/// Hotbar slot holding `item`, if any.
pub fn in_hotbar(bot: &Client, item: &str) -> Result<Option<u8>, String> {
    let item = bare(item);
    Ok(hotbar(bot)?
        .iter()
        .position(|stack| name_of(stack).as_deref() == Some(item))
        .map(|slot| slot as u8))
}

/// Main-inventory slot holding `item`, if any. Hotbar slots are not searched.
pub fn in_main(bot: &Client, item: &str) -> Result<Option<usize>, String> {
    let item = bare(item);
    let menu = player_menu(bot)?;
    let slots = menu.slots();
    Ok((MAIN_FIRST..=MAIN_LAST)
        .find(|index| slots.get(*index).and_then(name_of).as_deref() == Some(item)))
}

/// First empty hotbar slot.
pub fn free_hotbar(bot: &Client) -> Result<Option<u8>, String> {
    Ok(hotbar(bot)?
        .iter()
        .position(|stack| !stack.is_present())
        .map(|slot| slot as u8))
}

/// One line of what the hotbar holds, with the held slot bracketed.
pub fn summary(bot: &Client) -> Result<String, String> {
    let held = bot
        .selected_hotbar_slot()
        .map_err(|error| format!("no selected slot: {error}"))?;
    let parts: Vec<String> = hotbar(bot)?
        .iter()
        .enumerate()
        .map(|(slot, stack)| {
            let text = match name_of(stack) {
                Some(name) => format!("{name} x{}", stack.count()),
                None => "empty".to_owned(),
            };
            if slot as u8 == held {
                format!("[{text}]")
            } else {
                text
            }
        })
        .collect();
    Ok(parts.join(", "))
}

/// One line per stack of `items` the bot carries, with what is left in it.
///
/// A tool is chosen by its remaining durability, and two stacks with the same
/// name are not the same tool: `!tools` has to show the number, not the name.
pub fn report(bot: &Client, items: &[&str]) -> Result<String, String> {
    let wanted: Vec<&str> = items.iter().map(|item| bare(item)).collect();
    let menu = player_menu(bot)?;
    let slots = menu.slots();
    let held = bot
        .selected_hotbar_slot()
        .map_err(|error| format!("no selected slot: {error}"))?;

    let mut parts: Vec<String> = Vec::new();
    for (index, stack) in slots.iter().enumerate() {
        let Some(name) = name_of(stack) else {
            continue;
        };
        if !wanted.contains(&name.as_str()) {
            continue;
        }
        let uses = match durability(stack) {
            Some((left, max)) if retired(stack) => format!("{left}/{max} retired"),
            Some((left, max)) => format!("{left}/{max}"),
            None => "unbreakable".to_owned(),
        };
        let place = match index.checked_sub(HOTBAR_FIRST) {
            Some(hotbar) if hotbar <= 8 => {
                if hotbar as u8 == held {
                    format!("hotbar {hotbar} (held)")
                } else {
                    format!("hotbar {hotbar}")
                }
            }
            _ => format!("slot {index}"),
        };
        parts.push(format!("{name} {uses} @ {place}"));
    }

    if parts.is_empty() {
        return Ok(format!("none of {}", items.join(", ")));
    }
    Ok(parts.join(" \u{00b7} "))
}

/// Make hotbar slot `slot` the held one.
///
/// The change lands on the next `Update`, so a caller that acts on the held item
/// immediately after should let a tick pass.
pub fn select(bot: &Client, slot: u8) -> Result<(), String> {
    if slot > 8 {
        return Err(format!("hotbar slot {slot} is outside 0..=8"));
    }
    bot.set_selected_hotbar_slot(slot);
    Ok(())
}

/// Translate a player-menu slot into the open window's numbering.
fn active_index(bot: &Client, slot: usize) -> Result<(i32, usize), String> {
    let inventory = bot
        .component::<Inventory>()
        .map_err(|error| format!("no inventory: {error}"))?;
    if inventory.id == 0 {
        return Ok((0, slot));
    }

    // A chest window repeats the player's 36 inventory slots directly after its
    // own contents, so the offset from the main inventory is the mapping.
    let offset = slot
        .checked_sub(MAIN_FIRST)
        .filter(|offset| *offset < 36)
        .ok_or_else(|| format!("slot {slot} has no place in the open container"))?;
    let player = inventory.menu().player_slots_range();
    Ok((inventory.id, *player.start() + offset))
}

fn cursor_empty(bot: &Client) -> Result<bool, String> {
    let inventory = bot
        .component::<Inventory>()
        .map_err(|error| format!("no inventory: {error}"))?;
    Ok(inventory.carried.is_empty())
}

/// Wait for the server's menu to satisfy `done`.
///
/// The click is applied by the server, not by us, so the only proof it landed is
/// the menu that comes back. A click the server refuses leaves the menu
/// unchanged, which is what makes this an answer rather than a timeout.
async fn wait_for(
    bot: &Client,
    what: &str,
    mut done: impl FnMut() -> Result<bool, String>,
) -> Result<(), String> {
    for _ in 0..CLICK_TICKS {
        if done()? {
            return Ok(());
        }
        bot.wait_ticks(1).await;
    }
    if done()? {
        Ok(())
    } else {
        Err(format!("server did not apply {what}"))
    }
}

/// Move the stack in `from` to `to`, both player-menu slots.
///
/// A pickup and a place, which is exactly what the mouse does: the item goes to
/// the cursor and then into the target slot. If the target held something, that
/// something comes back to `from` — a swap, same as the game.
pub async fn move_to(bot: &Client, from: usize, to: usize) -> Result<(), String> {
    if from == to {
        return Ok(());
    }
    if !cursor_empty(bot)? {
        return Err("the cursor is already holding a stack".to_owned());
    }
    let moving = at(bot, from)?.ok_or_else(|| format!("slot {from} is empty"))?;

    let (window, active_from) = active_index(bot, from)?;
    let (_, active_to) = active_index(bot, to)?;

    let handle = ContainerHandleRef::new(window, bot.clone());
    handle.click(PickupClick::Left {
        slot: Some(active_from as u16),
    });
    // Paper drops a second click that arrives in the same tick as the first.
    bot.wait_ticks(1).await;
    handle.click(PickupClick::Left {
        slot: Some(active_to as u16),
    });

    wait_for(bot, &format!("{moving} to reach slot {to}"), || {
        Ok(at(bot, to)?.as_deref() == Some(moving.as_str()))
    })
    .await
}

/// Make player-menu slot `source` the held item, swapping it into the hotbar
/// when it is not there already.
async fn bring_to_hand(bot: &Client, source: usize, what: &str) -> Result<Held, String> {
    if (HOTBAR_FIRST..=HOTBAR_FIRST + 8).contains(&source) {
        let slot = (source - HOTBAR_FIRST) as u8;
        select(bot, slot)?;
        return Ok(Held {
            slot,
            item: what.to_owned(),
            displaced: None,
        });
    }

    let slot = match free_hotbar(bot)? {
        Some(slot) => slot,
        None => bot
            .selected_hotbar_slot()
            .map_err(|error| format!("no selected slot: {error}"))?,
    };
    let displaced = at(bot, HOTBAR_FIRST + slot as usize)?;

    let (window, active_source) = active_index(bot, source)?;
    let handle = ContainerHandleRef::new(window, bot.clone());
    handle.click(SwapClick {
        source_slot: active_source as u16,
        target_slot: slot,
    });

    wait_for(bot, &format!("{what} to reach hotbar slot {slot}"), || {
        Ok(in_hotbar(bot, what)?.is_some())
    })
    .await?;

    let slot = in_hotbar(bot, what)?
        .ok_or_else(|| format!("{what} did not reach the hotbar"))?;
    select(bot, slot)?;
    Ok(Held {
        slot,
        item: what.to_owned(),
        displaced,
    })
}

/// Make `item` the held hotbar slot, pulling it up from the main inventory when
/// that is where it is.
///
/// The move is a number-key swap, so it displaces whatever was in the hotbar
/// slot; that is what the key does in the game, and the displaced item is
/// reported rather than quietly lost. An empty slot is preferred, and the
/// currently held slot is the only thing ever displaced.
pub async fn hold(bot: &Client, item: &str) -> Result<Held, String> {
    let item = bare(item);

    if let Some(slot) = in_hotbar(bot, item)? {
        select(bot, slot)?;
        return Ok(Held {
            slot,
            item: item.to_owned(),
            displaced: None,
        });
    }

    let Some(source) = in_main(bot, item)? else {
        return Err(format!("no {item} in the inventory"));
    };
    bring_to_hand(bot, source, item).await
}

/// Damage left on a stack and the amount it started with, or `None` when the
/// stack is not breakable.
///
/// Unbreakable items come back as `None` for the same reason a block does: the
/// caller only asks so it can replace a worn tool, and neither ever wears out.
pub fn durability(stack: &ItemStack) -> Option<(i32, i32)> {
    if stack.get_component::<components::Unbreakable>().is_some() {
        return None;
    }
    let max = stack.get_component::<components::MaxDamage>()?.amount;
    let damage = stack
        .get_component::<components::Damage>()
        .map_or(0, |damage| damage.amount);
    Some((max - damage, max))
}

/// Durability percentage below which a tool is not used.
///
/// The owner repairs worn tools, so spending the last 15% of a diamond axe is
/// worse than swinging a hand: it destroys a repairable stack to save a fraction
/// of a second, and the replacement costs a walk to the chest. At or above the
/// line the tool is still worth swinging.
pub const TOOL_RETIRE_PERCENT: i32 = 15;

/// True when `stack` is a tool that has fallen below
/// [`TOOL_RETIRE_PERCENT`].
///
/// Unbreakable stacks and stacks with no damage component are never retired:
/// neither of them wears out.
pub fn retired(stack: &ItemStack) -> bool {
    durability(stack).is_some_and(|(left, max)| left * 100 < max * TOOL_RETIRE_PERCENT)
}

/// [`hold_any`], but only a stack with at least `percent` of its durability left
/// is eligible.
///
/// A tool spends durability every swing, so "the first axe in the inventory"
/// stops being the right axe long before the job is over: at zero the server
/// destroys the stack in the middle of a break and the next log costs a walk
/// back to the chest. Picking by remaining damage is the difference between a
/// farm that runs until the chest is empty and one that runs until the first
/// axe is.
pub async fn hold_any_above(
    bot: &Client,
    items: &[&str],
    percent: i32,
) -> Result<Held, String> {
    let wanted: Vec<&str> = items.iter().map(|item| bare(item)).collect();
    let menu = player_menu(bot)?;
    let slots = menu.slots().to_vec();

    let mut found: Option<(usize, String)> = None;
    for (index, stack) in slots.iter().enumerate() {
        let Some(name) = name_of(stack) else {
            continue;
        };
        if !wanted.contains(&name.as_str()) {
            continue;
        }
        // A stack without a durability component (a plain item that somehow
        // shares a name) is not a tool that will break, so it passes.
        if durability(stack).is_some_and(|(left, max)| left * 100 < max * percent) {
            continue;
        }
        found = Some((index, name));
        break;
    }

    match found {
        Some((source, name)) => bring_to_hand(bot, source, &name).await,
        None => Err(format!(
            "no {} with at least {percent}% durability left",
            items.join(", ")
        )),
    }
}

/// Eat until hunger reaches `target`, or nothing edible is left.
///
/// `start_use_item` behaves like holding the right button: the server consumes
/// the item and the client keeps using it until it is done. Success is the
/// hunger value, which is the server's — not a tick count, not a packet ack.
/// At most four items per call, because a food bar that never rises is a bug to
/// report, not a loop to spin in.
///
/// The head turns to the sky first. `start_use_item` is a right click, and
/// azalea sends the block form of it whenever the crosshair is on a block within
/// reach — standing in a farm looking at the dirt is always that case, and the
/// server does not eat through a block interaction. Looking up makes the same
/// call a plain use-item packet, which is what eating is.
pub async fn eat_until(
    bot: &Client,
    foods: &[&str],
    target: u32,
) -> Result<Option<String>, String> {
    let look = bot.direction().ok();
    let mut eaten: Vec<String> = Vec::new();
    let outcome = eat_loop(bot, foods, target, &mut eaten).await;
    if let Some(look) = look {
        let _ = bot.set_direction(look.y_rot(), look.x_rot());
    }
    outcome?;
    Ok((!eaten.is_empty()).then(|| eaten.join(", ")))
}

async fn eat_loop(
    bot: &Client,
    foods: &[&str],
    target: u32,
    eaten: &mut Vec<String>,
) -> Result<(), String> {
    for _ in 0..4 {
        let food = bot
            .hunger()
            .map_err(|error| format!("no hunger: {error}"))?
            .food;
        if food >= target {
            break;
        }

        let Some(item) = foods.iter().find(|item| count(bot, item).unwrap_or(0) > 0) else {
            break;
        };
        let held = hold(bot, item).await?;
        // The held slot changes on the next update; using the item in the same
        // tick eats whatever was in hand before.
        bot.wait_ticks(2).await;
        if let Ok(eye) = bot.entity().position() {
            bot.look_at(eye + azalea::core::position::Vec3::new(0.0, 40.0, 0.0));
            bot.wait_ticks(1).await;
        }
        bot.start_use_item();

        let mut after = food;
        for _ in 0..40 {
            bot.wait_ticks(2).await;
            after = bot
                .hunger()
                .map_err(|error| format!("no hunger: {error}"))?
                .food;
            if after > food {
                break;
            }
        }
        if after == food {
            return Err(format!(
                "{} did not raise hunger (still {food}); stopping so a full or blocked food bar is not a loop",
                held.item
            ));
        }
        eaten.push(format!("{} +{}", held.item, after - food));
    }

    Ok(())
}

/// Put `item` into an equipment slot.
///
/// Pick up, then place. The number-key swap cannot do this: vanilla maps it to
/// the hotbar and the offhand only, never to an armour slot.
pub async fn equip(bot: &Client, item: &str, slot: Equip) -> Result<(), String> {
    let item = bare(item);
    if window(bot)? != 0 {
        return Err("close the container before equipping".to_owned());
    }
    let target = slot.slot();
    if at(bot, target)?.as_deref() == Some(item) {
        // Already worn. Clicking anyway would pick the item up only to put it
        // back, and every extra click is a chance for the server to disagree.
        println!("[equip] {item} already in {slot:?}");
        return Ok(());
    }

    let source = match in_main(bot, item)? {
        Some(slot) => slot,
        None => match in_hotbar(bot, item)? {
            Some(hotbar) => HOTBAR_FIRST + hotbar as usize,
            None => return Err(format!("no {item} in the inventory")),
        },
    };
    move_to(bot, source, target).await?;
    println!("[equip] {item} from slot {source} -> {slot:?}");
    Ok(())
}
