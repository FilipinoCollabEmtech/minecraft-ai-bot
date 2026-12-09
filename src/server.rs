//! What the server has actually said about the world.
//!
//! The local world is not evidence. azalea predicts a break the moment its own
//! dig completes: it writes air into the world and only rolls that back when the
//! server's answer arrives. Reading the block back after a swing therefore
//! reports a harvest the server never accepted — every "broke oak_leaves" in
//! testing was a prediction that reappeared on the next chunk resync.
//!
//! A `ClientboundBlockUpdate` is the only statement of fact. This module keeps
//! the last one per position, in arrival order, so a miner can ask "has the
//! server said anything about this block since I started swinging?".

use std::{
    collections::HashMap,
    sync::{
        LazyLock, RwLock,
        atomic::{AtomicU64, Ordering},
    },
};

use azalea::{
    BlockPos,
    app::{App, Plugin},
    core::tick::GameTick,
    ecs::prelude::*,
    packet::game::ReceiveGamePacketEvent,
    protocol::packets::game::ClientboundGamePacket,
};

/// One block change the server sent.
#[derive(Clone, Debug)]
pub struct Update {
    pub id: String,
    pub seq: u64,
}

/// Arrival order. A monotonically increasing number is enough: positions are
/// compared against a mark taken before an action, not relative to each other.
static SEQ: AtomicU64 = AtomicU64::new(0);

static UPDATES: LazyLock<RwLock<HashMap<BlockPos, Update>>> =
    LazyLock::new(|| RwLock::new(HashMap::new()));

/// The counter to hand to [`since`] to ask about everything from this moment on.
pub fn sequence() -> u64 {
    SEQ.load(Ordering::SeqCst)
}

/// What the server last said changed at `pos`, if it said it after `mark`.
pub fn since(pos: BlockPos, mark: u64) -> Option<Update> {
    let updates = UPDATES.read().ok()?;
    updates
        .get(&pos)
        .filter(|update| update.seq > mark)
        .cloned()
}

/// Drop everything remembered for the whole world. Called on spawn: a reconnect
/// resends the chunks, and an old entry would be answered as if it were news.
pub fn reset() {
    if let Ok(mut updates) = UPDATES.write() {
        updates.clear();
    }
    SEQ.store(0, Ordering::SeqCst);
}

/// Record a packet the server sent.
///
/// Every block update is printed. They are rare — one line per block a player
/// or a job changes, plus whatever else moves in the world — and the `[srv]`
/// trace is what makes a refused interaction visible instead of silent.
pub fn observe(packet: &ClientboundGamePacket) {
    match packet {
        ClientboundGamePacket::BlockChangedAck(ack) => {
            // Paper acknowledges a block action before it decides whether to
            // allow it, so an ack proves the server parsed what we sent. No ack
            // means the action never reached the game at all.
            println!("[srv] ack {}", ack.seq);
        }
        ClientboundGamePacket::PlayerPosition(teleport) => {
            // The server's own idea of where we are. It only sends one when it
            // wants us somewhere else, so a stream of them — or one that lands
            // far from where we think we are — means the two positions have
            // come apart. Every block action is measured against the server's
            // position, not ours, which is how a bot can aim perfectly at a
            // block and have the server call it out of reach.
            println!(
                "[sync] teleport #{} -> {:?} (relative {})",
                teleport.id, teleport.change.pos, teleport.relative.x
            );
            if let Some(perception) = crate::sense::latest() {
                let ours = perception.position;
                let theirs = teleport.change.pos;
                let gap = ((ours.x - theirs.x).powi(2)
                    + (ours.y - theirs.y).powi(2)
                    + (ours.z - theirs.z).powi(2))
                .sqrt();
                println!("[sync] we were at {ours:?}, gap {gap:.1}");
            }
        }
        ClientboundGamePacket::BlockDestruction(crack) => {
            // The crack overlay is the server announcing its break timer. A dig
            // that produces no `[crack]` line never started a timer — the action
            // was dropped before `handleBlockBreakAction` — while one that
            // counts 0..9 and then resyncs the block was refused at the end.
            println!("[crack] {} stage {}", crack.pos, crack.progress);
        }
        ClientboundGamePacket::BlockUpdate(update) => {
            record(update.pos, update.block_state.to_trait().id());
        }
        ClientboundGamePacket::SectionBlocksUpdate(update) => {
            // A single break normally arrives as one `BlockUpdate`, but batched
            // changes arrive as a section patch. Ignoring those makes a real
            // break look like silence, and silence is the one answer a miner
            // must never invent.
            for entry in &update.states {
                let pos = BlockPos::new(
                    (update.section_pos.x << 4) + i32::from(entry.pos.x),
                    (update.section_pos.y << 4) + i32::from(entry.pos.y),
                    (update.section_pos.z << 4) + i32::from(entry.pos.z),
                );
                record(pos, entry.state.to_trait().id());
            }
        }
        _ => {}
    }
}

fn record(pos: BlockPos, id: &str) {
    let seq = SEQ.fetch_add(1, Ordering::SeqCst) + 1;

    println!("[srv] {pos} -> {id}");

    if let Ok(mut updates) = UPDATES.write() {
        updates.insert(
            pos,
            Update {
                id: id.to_owned(),
                seq,
            },
        );
    }
}

/// Feeds [`observe`] from the packet messages, in place.
///
/// azalea's `packet-event` feature forwards *every* game packet through a
/// per-client channel that the swarm drains one handler call at a time. A busy
/// server pushes that past a thousand items; the handler falls behind and every
/// event behind it — chat, spawn, disconnect — waits, while the client skips
/// ticks to catch up. That is a bot that has silently stopped taking orders
/// while its connection is perfectly healthy.
///
/// Reading the messages here costs only the packets this module acts on, and no
/// feature has to be enabled to get them.
pub struct ServerPlugin;

impl Plugin for ServerPlugin {
    fn build(&self, app: &mut App) {
        app.add_systems(GameTick, observe_packets);
    }
}

fn observe_packets(mut packets: MessageReader<ReceiveGamePacketEvent>) {
    for received in packets.read() {
        observe(&received.packet);
    }
}
