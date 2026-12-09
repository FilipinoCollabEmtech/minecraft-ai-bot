//! A cheap snapshot of everything the bot can know about itself and its
//! surroundings, published at 10 Hz and read by chat commands, the job runner
//! and (later) the survival gate.
//!
//! Block data is deliberately absent: a 32³ region is 32k reads and must stay
//! lazy, inside the pathfinder where `CachedWorld` already handles caching.

use std::time::Instant;

use azalea::{
    core::position::Vec3,
    registry::{
        builtin::{EntityKind, ItemKind},
        item::ItemStack,
    },
};

/// One occupied inventory slot.
#[derive(Clone, Debug)]
pub struct Slot {
    /// Index into the active menu. For the player menu this is the raw slot
    /// index the click protocol uses, not a hotbar index.
    pub index: usize,
    pub kind: ItemKind,
    pub count: u32,
}

/// Another entity within [`crate::sense::NEARBY_RADIUS`] of the bot.
#[derive(Clone, Debug)]
#[allow(dead_code)] // position/health are read by the survival gate in Phase 5.
pub struct Nearby {
    pub kind: EntityKind,
    pub position: Vec3,
    pub distance: f64,
    pub health: Option<f32>,
}

impl Nearby {
    /// Registry name without the `minecraft:` namespace.
    pub fn name(&self) -> &'static str {
        self.kind.to_str().trim_start_matches("minecraft:")
    }
}

/// The 10 Hz perception snapshot.
///
/// Fields that no current command reads are still sampled because the legs,
/// hands and survival phases consume them; they stay here rather than being
/// recomputed ad hoc later.
#[derive(Clone, Debug)]
#[allow(dead_code)]
pub struct Perception {
    pub sampled_at: Instant,
    pub seq: u64,

    pub health: f32,
    pub food: u32,
    pub saturation: f32,

    pub position: Vec3,
    pub velocity: Vec3,
    pub yaw: f32,
    pub pitch: f32,
    pub on_ground: bool,
    pub fall_distance: f64,

    pub selected_hotbar: u8,
    /// First menu index that maps to hotbar slot 0.
    pub hotbar_start: usize,
    /// Inclusive menu index range holding the 36 player inventory slots.
    pub player_range: (usize, usize),
    /// Occupied slots only.
    pub slots: Vec<Slot>,

    pub nearby: Vec<Nearby>,
}

#[allow(dead_code)] // helpers are used from Phase 2 onward
impl Perception {
    pub fn block_pos(&self) -> azalea::core::position::BlockPos {
        azalea::core::position::BlockPos::from(self.position)
    }

    /// Total count of `kind` across the player inventory.
    pub fn count(&self, kind: ItemKind) -> u32 {
        self.slots
            .iter()
            .filter(|slot| slot.kind == kind)
            .map(|slot| slot.count)
            .sum()
    }

    /// Total count of an item by registry name, with or without the
    /// `minecraft:` prefix.
    pub fn count_named(&self, name: &str) -> u32 {
        let name = name.trim_start_matches("minecraft:");
        self.slots
            .iter()
            .filter(|slot| slot.kind.to_str().trim_start_matches("minecraft:") == name)
            .map(|slot| slot.count)
            .sum()
    }

    pub fn has(&self, kind: ItemKind) -> bool {
        self.count(kind) > 0
    }

    /// First menu slot holding `kind`, preferring the hotbar so the caller can
    /// select it without a click.
    pub fn slot_of(&self, kind: ItemKind) -> Option<usize> {
        self.slots
            .iter()
            .find(|slot| slot.kind == kind && self.hotbar_index(slot.index).is_some())
            .or_else(|| self.slots.iter().find(|slot| slot.kind == kind))
            .map(|slot| slot.index)
    }

    /// Hotbar index (0..=8) of `menu_index`, if it is in the hotbar.
    pub fn hotbar_index(&self, menu_index: usize) -> Option<u8> {
        let offset = menu_index.checked_sub(self.hotbar_start)?;
        (offset < 9).then_some(offset as u8)
    }

    /// Hotbar index holding `kind`, if any.
    pub fn hotbar_slot_of(&self, kind: ItemKind) -> Option<u8> {
        self.slots
            .iter()
            .find(|slot| slot.kind == kind)
            .and_then(|slot| self.hotbar_index(slot.index))
    }

    /// Occupied player inventory slots and the total (36: 27 storage + hotbar).
    /// Occupied slots and total slots the bot carries.
    ///
    /// The count covers everything the inventory line can list: the 36 storage
    /// and hotbar slots, the four armour slots and the offhand. Counting only
    /// the 36 made the line disagree with itself — eleven items listed above a
    /// `10/36`.
    pub fn fullness(&self) -> (usize, usize) {
        let (start, end) = self.player_range;
        let first = start.saturating_sub(4);
        let last = end + 1;
        let used = self
            .slots
            .iter()
            .filter(|slot| (first..=last).contains(&slot.index))
            .count();
        (used, last.saturating_sub(first) + 1)
    }

    /// `HP 20.0/20 · food 18/20 · sat 3.2 · -35.5 64.0 61.5`
    pub fn stats_line(&self) -> String {
        format!(
            "HP {:.1}/20 · food {}/20 · sat {:.1} · {:.1} {:.1} {:.1}{}",
            self.health,
            self.food,
            self.saturation,
            self.position.x,
            self.position.y,
            self.position.z,
            if self.on_ground { " · ground" } else { " · air" },
        )
    }

    /// Inventory as `oak_log x12, dirt x3`, truncated to fit one chat line.
    pub fn inventory_line(&self) -> String {
        let mut counts: Vec<(&'static str, u32)> = Vec::new();
        for slot in &self.slots {
            let name = slot.kind.to_str();
            match counts.iter_mut().find(|(known, _)| *known == name) {
                Some((_, count)) => *count += slot.count,
                None => counts.push((name, slot.count)),
            }
        }
        counts.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));

        let (used, total) = self.fullness();
        let mut line = String::new();
        for (name, count) in &counts {
            let part = format!(
                "{}{} x{}",
                if line.is_empty() { "" } else { ", " },
                name.trim_start_matches("minecraft:"),
                count
            );
            // Leave room for the slot-count suffix.
            if line.len() + part.len() > 180 {
                line.push_str(", …");
                break;
            }
            line.push_str(&part);
        }
        if line.is_empty() {
            line.push_str("empty");
        }
        format!("{line} ({used}/{total} slots)")
    }

    /// One-line summary of nearest entities, for `!near`.
    pub fn nearby_line(&self) -> String {
        if self.nearby.is_empty() {
            return "nothing within 16 blocks".to_owned();
        }
        self.nearby
            .iter()
            .take(6)
            .map(|entity| format!("{} {:.1}m", entity.name(), entity.distance))
            .collect::<Vec<_>>()
            .join(", ")
    }

    /// Build a slot list from a menu's raw contents.
    pub fn slots_from_menu(menu: &azalea::inventory::Menu) -> Vec<Slot> {
        menu.slots()
            .into_iter()
            .enumerate()
            .filter_map(|(index, stack)| match stack {
                ItemStack::Empty => None,
                ItemStack::Present(data) if data.count <= 0 => None,
                ItemStack::Present(data) => Some(Slot {
                    index,
                    kind: data.kind,
                    count: data.count as u32,
                }),
            })
            .collect()
    }
}
