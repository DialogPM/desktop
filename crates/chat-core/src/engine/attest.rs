//! End-to-end attested group membership.
//!
//! The server stores group membership and could add an account of its own (a "ghost") to a
//! group. Clients therefore keep their own membership list per group, changed only by group
//! control messages that arrive over pairwise Signal sessions:
//! * a snapshot of all members from an admin of the current attested list (or, for a group we
//!   learn about, from an admin listed in the snapshot that also lists us and adds us; it is
//!   held aside until a sync shows that the server too lists us as a member and the sender as
//!   an admin, so anyone who knows a group's id cannot make itself its admin for us before
//!   the real admins add us);
//! * JoinedByLink with a proof derived from the invite link secret (unknown to the server),
//!   from a member who also holds the group key, in a group whose link needs no approval, and
//!   whom no admin removed (a removed member may still know a link that was kept, and learn the
//!   new group key through somebody else's account: only an admin lets it back in);
//! * Left from the member who leaves.
//! Sender keys, the metadata key and profile keys go only to attested members, and group
//! content from anyone else is dropped. A ghost still receives the (server-routed) group
//! ciphertext but can never decrypt it; members see it flagged as unverified.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::Inner;
use crate::content::{AttestedMember, GroupChange, GroupControl};
use crate::crypto::{self, b64, unb64};
use crate::error::Result;
use crate::util::now_ms;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Attested {
    /// Group revision of the snapshot this state is based on (older snapshots are ignored).
    pub revision: i64,
    /// account id -> role ("admin" | "member").
    pub members: BTreeMap<String, String>,
    /// Taken over from the server's list without an end-to-end snapshot (groups that existed
    /// before attestation, or a group just joined by link until an admin sends a snapshot).
    #[serde(default)]
    pub tofu: bool,
    /// Accounts an admin removed: the link does not let them back in, until an admin adds them
    /// or lifts the ban (`GroupControl::readmitted`). Whoever leaves by itself is not here.
    /// Empty in lists stored before this was kept.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub removed: BTreeSet<String>,
}

/// Removed accounts sent along with a snapshot (a control message has a size limit).
const MAX_REMOVED_SENT: usize = 1000;

impl Attested {
    pub fn is_member(&self, account: &str) -> bool {
        self.members.contains_key(account)
    }
    pub fn is_admin(&self, account: &str) -> bool {
        self.members.get(account).map(String::as_str) == Some("admin")
    }
    pub fn snapshot(&self) -> Vec<AttestedMember> {
        self.members.iter().map(|(a, r)| AttestedMember { account: a.clone(), role: r.clone() }).collect()
    }
    /// An admin removed `account` (it did not leave by itself).
    pub(super) fn remove_by_admin(&mut self, account: &str) {
        self.members.remove(account);
        self.removed.insert(account.to_string());
    }
    /// Keeps the removals `known` before this list replaced it: a list from a client that does
    /// not track them may name an account it let back in with the link.
    pub(super) fn keep_removals(&mut self, known: &BTreeSet<String>, me: &str) {
        self.members.retain(|m, _| m == me || !known.contains(m));
        self.removed.extend(known.iter().filter(|r| *r != me).cloned());
    }
    fn from_snapshot(revision: i64, members: &[AttestedMember]) -> Attested {
        let members = members
            .iter()
            .map(|m| (m.account.clone(), if m.role == "admin" { "admin".to_string() } else { "member".to_string() }))
            .collect();
        Attested { revision, members, ..Default::default() }
    }
}

const BOOTSTRAP_FLAG: &str = "group_attest_bootstrapped";

fn key(group_id: &str) -> String {
    format!("group_attested:{group_id}")
}

/// First contact with a group, not confirmed yet (see `settle_first_contact`). Kept apart from
/// the attested list: nothing (other devices through the vault included) takes it as one.
fn pending_key(group_id: &str) -> String {
    format!("group_attest_pending:{group_id}")
}

/// When each member entered our attested list (ms, our clock), for those added while we were
/// in the group; members of the first list we knew are absent (they were there before us).
fn since_key(group_id: &str) -> String {
    format!("group_member_since:{group_id}")
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
struct FirstContact {
    sender: String,
    state: Attested,
}

/// Whether a snapshot may introduce us to a group we do not know: its sender lists itself as
/// admin and us, and the change adds us (or it comes from our own other device).
fn first_contact_acceptable(sender: &str, me: &str, snap: &[AttestedMember], change: &GroupChange) -> bool {
    let lists_sender_as_admin = snap.iter().any(|m| m.account == sender && m.role == "admin");
    let lists_me = snap.iter().any(|m| m.account == me);
    let adds_me = sender == me
        || match change {
            GroupChange::Created => true,
            GroupChange::MembersAdded { accounts } => accounts.iter().any(|a| a == me),
            _ => false,
        };
    lists_sender_as_admin && lists_me && adds_me
}

/// Whether the server's list (after a sync) confirms a first contact: we are a member of a
/// group we did not leave, and the sender is one of its admins.
fn server_confirms(sender: &str, me: &str, left: bool, members: &[super::groups::StoredMember]) -> bool {
    !left
        && members.iter().any(|m| m.account_id == me)
        && members.iter().any(|m| m.account_id == sender && m.role == "admin")
}

/// The list after an attested admin's snapshot. Its members count as they are, but an account
/// known as removed comes back only when the change adds it, or when the admin's client keeps
/// removals too (it sent its own) and no longer has this one.
fn after_snapshot(known: &BTreeSet<String>, me: &str, ctrl: &GroupControl, snap: &[AttestedMember]) -> Attested {
    let mut a = Attested::from_snapshot(ctrl.revision, snap);
    let added: &[String] = match &ctrl.change {
        GroupChange::MembersAdded { accounts } => accounts,
        _ => &[],
    };
    let mut removed = known.clone();
    removed.extend(ctrl.removed.iter().flatten().cloned());
    removed.retain(|r| !(a.is_member(r) && (added.contains(r) || ctrl.removed.as_ref().is_some_and(|s| !s.contains(r)))));
    a.keep_removals(&removed, me);
    a
}

/// What an attested admin's message says of removals, whatever its snapshot: the member it
/// removes (unless a newer list has it again), and those the admin lets use the link again.
fn note_removals(a: &mut Attested, ctrl: &GroupControl) {
    if let GroupChange::MemberRemoved { account } = &ctrl.change {
        if !a.is_member(account) {
            a.removed.insert(account.clone());
        }
    }
    for account in &ctrl.readmitted {
        a.removed.remove(account);
    }
}

/// Whether a JoinedByLink makes its sender an attested member: a valid link proof is not enough
/// when the link needs an admin's approval (the requester then holds the link but not the
/// group key; the admin who approves adds them with a snapshot). The group key the sender
/// sends must be ours: a link without approval hands out the current key, so only a requester
/// nobody let in lacks it, whatever the server says about approval. Never for an account an
/// admin removed: a conference or a call link keeps its link then, so the proof stays valid.
fn link_join_acceptable(removed: bool, proof_valid: bool, approval: bool, sender_key: &str, our_key: Option<&[u8]>) -> bool {
    !removed && proof_valid && !approval && our_key.is_some_and(|k| unb64(sender_key).is_ok_and(|s| crypto::ct_eq(&s, k)))
}

/// Notes when members entered the attested list (`since_key`).
fn note_member_since(since: &mut BTreeMap<String, i64>, before: Option<&Attested>, after: &Attested, now: i64) {
    let Some(before) = before else { return };
    for m in after.members.keys().filter(|m| !before.is_member(m)) {
        since.insert(m.clone(), now);
    }
    since.retain(|m, _| after.is_member(m));
}

impl Inner {
    pub fn attested(&self, group_id: &str) -> Option<Attested> {
        self.db.borrow().kv_get_json::<Attested>(&key(group_id)).ok().flatten()
    }

    pub(super) fn set_attested(&self, group_id: &str, a: &Attested) -> Result<()> {
        let before = self.attested(group_id);
        if before.as_ref() == Some(a) {
            return Ok(());
        }
        self.db.borrow().kv_set_json(&key(group_id), a)?;
        let mut since: BTreeMap<String, i64> = self.db.borrow().kv_get_json(&since_key(group_id))?.unwrap_or_default();
        let had = since.clone();
        note_member_since(&mut since, before.as_ref(), a, now_ms());
        if since != had {
            self.db.borrow().kv_set_json(&since_key(group_id), &since)?;
        }
        // Someone left the attested list: our next messages use a new sender key chain, given
        // to attested members only. The server's list is not what decides this (it could keep
        // a removed member listed so that nobody rotates).
        if before.is_some_and(|b| b.members.keys().any(|m| !a.is_member(m))) {
            self.rotate_distribution(group_id)?;
        }
        // Our other devices (and newly linked ones) share the list through the vault.
        self.vault_put_group(group_id);
        Ok(())
    }

    /// Whether `account` is an end-to-end attested member (we always count ourselves).
    pub fn is_attested_member(&self, group_id: &str, account: &str) -> bool {
        account == self.me().unwrap_or_default() || self.attested(group_id).is_some_and(|a| a.is_member(account))
    }

    pub fn is_attested_admin(&self, group_id: &str, account: &str) -> bool {
        self.attested(group_id).is_some_and(|a| a.is_admin(account))
    }

    /// When `account` entered the attested list on this device, if it was added while we were
    /// in the group (None: a member since before we knew the group).
    pub(super) fn attested_member_since(&self, group_id: &str, account: &str) -> Option<i64> {
        let since: BTreeMap<String, i64> = self.db.borrow().kv_get_json(&since_key(group_id)).ok().flatten()?;
        since.get(account).copied()
    }

    /// Ends a first contact with the group (`apply_control_attestation`) once a sync has
    /// fetched the server's list: confirmed, the snapshot becomes the attested list; else it
    /// is dropped, and the next admin who adds us introduces the group again. Without this, a
    /// member or a removed member who knows the group's id could hand us a list naming itself
    /// the only admin before the real admins add us, and we would then ignore them.
    pub(super) fn settle_first_contact(&self, group_id: &str) -> Result<()> {
        let Some(p) = self.db.borrow().kv_get_json::<FirstContact>(&pending_key(group_id))? else { return Ok(()) };
        self.db.borrow().kv_delete(&pending_key(group_id))?;
        let me = self.me()?;
        let confirmed = self.group_row(group_id)?.is_some_and(|g| server_confirms(&p.sender, &me, g.is_left(), &g.members));
        if !confirmed {
            log::warn!("group {group_id}: dropping the member list {} sent; the server does not list us with it as admin", p.sender);
        } else if self.attested(group_id).is_none() {
            self.set_attested(group_id, &p.state)?;
        }
        Ok(())
    }

    /// Server members that no admin has vouched for.
    pub fn unverified_members(&self, group_id: &str) -> Vec<String> {
        let Some(a) = self.attested(group_id) else { return Vec::new() };
        let me = self.me().unwrap_or_default();
        self.group_member_ids(group_id)
            .unwrap_or_default()
            .into_iter()
            .filter(|m| *m != me && !a.is_member(m))
            .collect()
    }

    /// One-time migration: groups that existed before attestation start from the server's
    /// list (trust on first use).
    pub(super) fn bootstrap_attestations(&self) -> Result<()> {
        if self.db.borrow().kv_get_json::<bool>(BOOTSTRAP_FLAG)?.unwrap_or(false) {
            return Ok(());
        }
        let groups: Vec<String> = self
            .db
            .borrow()
            .conn
            .prepare("SELECT group_id FROM groups WHERE left_group = 0")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for g in groups {
            if self.attested(&g).is_none() {
                self.attest_from_server(&g)?;
            }
        }
        self.db.borrow().kv_set_json(BOOTSTRAP_FLAG, &true)
    }

    /// Takes the server's current list as attested (TOFU). Only for the cases documented on
    /// `Attested::tofu`.
    pub(super) fn attest_from_server(&self, group_id: &str) -> Result<()> {
        let Some(g) = self.group_snapshot_from_server_row(group_id)? else { return Ok(()) };
        self.set_attested(group_id, &Attested { tofu: true, ..g })
    }

    fn group_snapshot_from_server_row(&self, group_id: &str) -> Result<Option<Attested>> {
        let row: Option<(i64, String)> = {
            use rusqlite::OptionalExtension;
            self.db
                .borrow()
                .conn
                .query_row("SELECT revision, members_json FROM groups WHERE group_id = ?1", [group_id], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?
        };
        let Some((revision, json)) = row else { return Ok(None) };
        let members: Vec<super::groups::StoredMember> = serde_json::from_str(&json).unwrap_or_default();
        Ok(Some(Attested {
            revision,
            members: members.into_iter().map(|m| (m.account_id, m.role)).collect(),
            ..Default::default()
        }))
    }

    /// Our own attested change (we are an admin, or we joined/left): applied locally before
    /// the control message is sent.
    pub(super) fn attest_local(&self, group_id: &str, f: impl FnOnce(&mut Attested)) -> Result<()> {
        let mut a = self.attested(group_id).unwrap_or_default();
        f(&mut a);
        self.promote_if_no_admin(group_id, &mut a);
        self.set_attested(group_id, &a)
    }

    /// Like the server: when the last admin is gone, the longest-standing remaining member
    /// becomes admin (decided from the server's join order, among attested members only).
    fn promote_if_no_admin(&self, group_id: &str, a: &mut Attested) {
        if a.members.is_empty() || a.members.values().any(|r| r == "admin") {
            return;
        }
        let order: Vec<String> = self
            .group_row(group_id)
            .ok()
            .flatten()
            .map(|g| {
                let mut m = g.members.clone();
                m.sort_by_key(|m| m.joined_at);
                m.into_iter().map(|m| m.account_id).collect()
            })
            .unwrap_or_default();
        let next = order.into_iter().find(|id| a.is_member(id)).or_else(|| a.members.keys().next().cloned());
        if let Some(id) = next {
            a.members.insert(id, "admin".into());
        }
    }

    /// The snapshot we attach to control messages, when we are an attested admin.
    pub(super) fn outgoing_snapshot(&self, group_id: &str) -> Option<Vec<AttestedMember>> {
        let a = self.attested(group_id)?;
        a.is_admin(&self.me().ok()?).then(|| a.snapshot())
    }

    /// The removals sent along with our snapshot, so that members who come later know them.
    pub(super) fn outgoing_removed(&self, group_id: &str) -> Vec<String> {
        self.attested(group_id).map(|a| a.removed.into_iter().take(MAX_REMOVED_SENT).collect()).unwrap_or_default()
    }

    /// We (an admin) lifted the ban of these accounts: the link lets them in again, here and
    /// on the members' devices.
    pub(super) fn readmit_removed(&self, group_id: &str, accounts: &[String]) -> Result<()> {
        let Some(mut a) = self.attested(group_id) else { return Ok(()) };
        a.removed.retain(|r| !accounts.contains(r));
        self.set_attested(group_id, &a)?;
        let targets: Vec<String> = a.members.into_keys().collect();
        self.send_group_control_to(group_id, GroupChange::Snapshot, &targets, self.outgoing_snapshot(group_id), None, accounts.to_vec())?;
        Ok(())
    }

    /// Proof for JoinedByLink (we hold the invite secret from the link).
    pub(super) fn join_proof_for(&self, group_id: &str, secret: &[u8; 16]) -> Result<String> {
        Ok(b64(crypto::join_proof(secret, group_id, &self.me()?)))
    }

    fn valid_join_proof(&self, group_id: &str, account: &str, proof: &str) -> bool {
        let Some(secret) = self.group_row(group_id).ok().flatten().and_then(|g| g.invite_secret) else { return false };
        let Ok(secret) = super::invites::parse_invite_link(&secret) else { return false };
        let expected = crypto::join_proof(&secret, group_id, account);
        unb64(proof).is_ok_and(|p| crypto::ct_eq(&p, &expected))
    }

    /// Whether a JoinedByLink from `account` may make it an attested member (`link_join_acceptable`).
    /// `removed`: an admin removed it.
    fn valid_link_join(&self, group_id: &str, account: &str, removed: bool, ctrl: &GroupControl) -> bool {
        let proof_valid = ctrl.join_proof.as_deref().is_some_and(|p| self.valid_join_proof(group_id, account, p));
        let row = self.group_row(group_id).ok().flatten();
        let approval = row.as_ref().is_some_and(|g| g.invite_approval);
        let our_key = row.and_then(|g| g.group_key_bytes());
        link_join_acceptable(removed, proof_valid, approval, &ctrl.group_key, our_key.as_deref())
    }

    /// Whether `sender` just introduced us to the group and the server has yet to confirm it
    /// (`settle_first_contact`).
    pub(super) fn first_contact_pending(&self, group_id: &str, sender: &str) -> bool {
        self.db
            .borrow()
            .kv_get_json::<FirstContact>(&pending_key(group_id))
            .ok()
            .flatten()
            .is_some_and(|p| p.sender == sender)
    }

    /// Applies a received control message to the attested list. Returns whether the sender
    /// may change the group key (an attested admin, judged before this message, or the
    /// sender of a first contact, whose key the following sync needs).
    pub(super) fn apply_control_attestation(&self, sender: &str, ctrl: &GroupControl) -> Result<bool> {
        let gid = &ctrl.group_id;
        let me = self.me()?;
        let before = self.attested(gid);
        let sender_admin = before.as_ref().is_some_and(|a| a.is_admin(sender));
        let mut next = before.clone();
        let mut introduced = false;
        if let Some(snap) = &ctrl.members {
            let lists_me = snap.iter().any(|m| m.account == me);
            let acceptable = match &before {
                // An attested admin's newer snapshot is authoritative.
                Some(a) if !a.tofu => sender_admin && ctrl.revision >= a.revision,
                // TOFU state: an admin of that state replaces it with a real snapshot.
                Some(a) => a.is_admin(sender) && lists_me && ctrl.revision >= a.revision,
                // A group we do not know yet: first contact is trust on first use (the admin
                // who adds us, authenticated by Signal), like identity keys; it is held until
                // the sync that follows shows the server agrees (`settle_first_contact`).
                None => {
                    if first_contact_acceptable(sender, &me, snap, &ctrl.change) {
                        let p = FirstContact { sender: sender.to_string(), state: after_snapshot(&BTreeSet::new(), &me, ctrl, snap) };
                        self.db.borrow().kv_set_json(&pending_key(gid), &p)?;
                        introduced = true;
                    }
                    false
                }
            };
            if acceptable {
                let known = before.as_ref().map(|a| a.removed.clone()).unwrap_or_default();
                next = Some(after_snapshot(&known, &me, ctrl, snap));
            } else if !introduced {
                log::warn!("ignoring group snapshot for {gid} from {sender} (not an attested admin)");
            }
        }
        if let (true, Some(a)) = (sender_admin, next.as_mut()) {
            note_removals(a, ctrl);
        }
        match &ctrl.change {
            GroupChange::JoinedByLink => {
                let removed = sender != me && next.as_ref().is_some_and(|a| a.removed.contains(sender));
                let valid = self.valid_link_join(gid, sender, removed, ctrl);
                if let (true, Some(a)) = (valid, next.as_mut()) {
                    a.members.entry(sender.to_string()).or_insert_with(|| "member".into());
                } else if !valid {
                    log::warn!("JoinedByLink in {gid} from {sender} not accepted (removed by an admin, no valid link proof, an approval link, or not the group key)");
                }
            }
            GroupChange::Left => {
                if let Some(a) = next.as_mut() {
                    a.members.remove(sender);
                }
            }
            _ => {}
        }
        if let Some(mut a) = next {
            self.promote_if_no_admin(gid, &mut a);
            if Some(&a) != before.as_ref() {
                self.set_attested(gid, &a)?;
            }
        }
        // Key changes: only an attested admin (as known before this message), or the admin
        // whose snapshot just introduced us to the group.
        Ok(sender_admin || introduced)
    }

    /// Keeps a sender key from a not (yet) attested member.
    pub(super) fn hold_sender_key(&self, group_id: &str, account: &str, device: u32, skdm: &str) -> Result<()> {
        let k = format!("held_skdm:{group_id}");
        let mut held: Vec<(String, u32, String)> = self.db.borrow().kv_get_json(&k)?.unwrap_or_default();
        held.retain(|(a, d, _)| !(a == account && *d == device));
        held.push((account.to_string(), device, skdm.to_string()));
        // Bounded: a server could flood us with keys from accounts of its own.
        if held.len() > 256 {
            held.drain(..held.len() - 256);
        }
        self.db.borrow().kv_set_json(&k, &held)
    }

    /// Processes held sender keys of members that are attested now.
    pub(super) async fn release_held_sender_keys(&self, group_id: &str) -> Result<()> {
        use libsignal_protocol::{process_sender_key_distribution_message, DeviceId, ProtocolAddress, SenderKeyDistributionMessage};
        let k = format!("held_skdm:{group_id}");
        let held: Vec<(String, u32, String)> = self.db.borrow().kv_get_json(&k)?.unwrap_or_default();
        if held.is_empty() {
            return Ok(());
        }
        let (ready, keep): (Vec<_>, Vec<_>) = held.into_iter().partition(|(a, _, _)| self.is_attested_member(group_id, a));
        self.db.borrow().kv_set_json(&k, &keep)?;
        for (account, device, skdm) in ready {
            let Ok(dev) = DeviceId::new(device as u8) else { continue };
            let addr = ProtocolAddress::new(account.clone(), dev);
            let Ok(msg) = unb64(&skdm).map_err(|_| ()).and_then(|b| SenderKeyDistributionMessage::try_from(&b[..]).map_err(|_| ())) else { continue };
            let mut st = self.signal_store()?;
            if let Err(e) = process_sender_key_distribution_message(&addr, &msg, &mut st).await {
                log::warn!("held sender key from {account}: {e}");
            }
        }
        Ok(())
    }

    /// Flags (once) server-side members nobody vouched for, in the conversation.
    pub(super) fn note_unverified_members(&self, group_id: &str, conv_id: &str) -> Result<()> {
        for account in self.unverified_members(group_id) {
            let flag = format!("group_unverified_noticed:{group_id}:{account}");
            if self.db.borrow().kv_get_json::<bool>(&flag)?.unwrap_or(false) {
                continue;
            }
            self.db.borrow().kv_set_json(&flag, &true)?;
            log::warn!("group {group_id}: {account} is listed by the server but no admin confirmed it");
            self.insert_system_message(conv_id, "group_member_unverified", None, vec![account.clone()], None, Some(format!("unverified-{group_id}-{account}")), now_ms())?;
        }
        Ok(())
    }
}

#[cfg(feature = "insecure-test-hooks")]
impl Inner {
    /// TEST ONLY: behave like a modified client that trusts the server's member list (to show
    /// that honest members never hand such a client their keys).
    pub async fn insecure_trust_server_group(&self, group_id: &str) -> Result<()> {
        self.sync_group(group_id, None).await?;
        let mut a = self.group_snapshot_from_server_row(group_id)?.unwrap_or_default();
        a.tofu = false;
        self.db.borrow().kv_set_json(&key(group_id), &a)?;
        self.release_held_sender_keys(group_id).await
    }
}

#[cfg(test)]
mod tests {
    use super::super::groups::StoredMember;
    use super::*;

    const ME: &str = "me";

    fn snap(list: &[(&str, &str)]) -> Vec<AttestedMember> {
        list.iter().map(|(a, r)| AttestedMember { account: a.to_string(), role: r.to_string() }).collect()
    }

    fn stored(list: &[(&str, &str)]) -> Vec<StoredMember> {
        list.iter().map(|(a, r)| StoredMember { account_id: a.to_string(), role: r.to_string(), joined_at: 0, added_by: None }).collect()
    }

    /// X-400150f996: a snapshot introduces a group only together with a change that adds us,
    /// and only until the server's list says otherwise.
    #[test]
    fn a_first_contact_needs_a_change_that_adds_us_and_the_servers_agreement() {
        let s = snap(&[("eve", "admin"), (ME, "member")]);
        let adds_me = GroupChange::MembersAdded { accounts: vec![ME.into()] };
        assert!(first_contact_acceptable("eve", ME, &s, &adds_me));
        assert!(first_contact_acceptable("eve", ME, &s, &GroupChange::Created));
        // A bare snapshot, or a change about someone else, does not add us.
        assert!(!first_contact_acceptable("eve", ME, &s, &GroupChange::Snapshot));
        assert!(!first_contact_acceptable("eve", ME, &s, &GroupChange::MembersAdded { accounts: vec!["bob".into()] }));
        // Our own devices may tell us of a group whatever the change.
        let mine = snap(&[(ME, "admin")]);
        assert!(first_contact_acceptable(ME, ME, &mine, &GroupChange::Snapshot));
        // Not listing us, or not naming its sender admin.
        assert!(!first_contact_acceptable("eve", ME, &snap(&[("eve", "admin")]), &adds_me));
        assert!(!first_contact_acceptable("eve", ME, &snap(&[("eve", "member"), (ME, "member")]), &adds_me));

        // The sync after it: a member (not admin) of the real group, a removed member, or a
        // group we are not in is not confirmed; the admin who really added us is.
        let server = stored(&[("ana", "admin"), ("eve", "member"), (ME, "member")]);
        assert!(!server_confirms("eve", ME, false, &server));
        assert!(server_confirms("ana", ME, false, &server));
        assert!(!server_confirms("eve", ME, false, &stored(&[("ana", "admin"), (ME, "member")])));
        assert!(!server_confirms("ana", ME, false, &stored(&[("ana", "admin"), ("eve", "member")])));
        assert!(!server_confirms("ana", ME, true, &server));
    }

    /// F-29afe56480: a link proof alone does not make a member of a group whose link needs an
    /// admin's approval, nor of one whose key the sender does not hold.
    #[test]
    fn a_link_join_needs_no_approval_and_the_group_key() {
        let key = [7u8; 32];
        let k = b64(&key);
        assert!(link_join_acceptable(false, true, false, &k, Some(&key)));
        assert!(!link_join_acceptable(true, true, false, &k, Some(&key)), "an admin removed it");
        assert!(!link_join_acceptable(false, false, false, &k, Some(&key)), "no valid proof");
        assert!(!link_join_acceptable(false, true, true, &k, Some(&key)), "the link needs approval");
        // A requester who holds the link but was never let in has no group key: whatever the
        // server says about approval.
        assert!(!link_join_acceptable(false, true, false, &b64(&[9u8; 32]), Some(&key)));
        assert!(!link_join_acceptable(false, true, false, "not base64!", Some(&key)));
        assert!(!link_join_acceptable(false, true, false, &k, None));
    }

    fn ctrl(change: GroupChange, members: &[(&str, &str)], removed: Option<&[&str]>) -> GroupControl {
        GroupControl {
            group_id: "g".into(),
            group_key: String::new(),
            revision: 5,
            change,
            id: "i".into(),
            members: Some(snap(members)),
            join_proof: None,
            removed: removed.map(|r| r.iter().map(|a| a.to_string()).collect()),
            readmitted: vec![],
        }
    }

    fn set(list: &[&str]) -> BTreeSet<String> {
        list.iter().map(|a| a.to_string()).collect()
    }

    /// An account an admin removed stays out until an admin adds it or lifts its ban, whatever
    /// the client of the admin whose snapshot arrives.
    #[test]
    fn a_removed_account_comes_back_only_through_an_admin() {
        let without = [("ana", "admin"), (ME, "member")];
        let with = [("ana", "admin"), (ME, "member"), ("bob", "member")];
        let removal = || GroupChange::MemberRemoved { account: "bob".into() };

        // The removal is noted from a client that keeps removals and from an older one.
        for sent in [None, Some(&["bob"][..])] {
            let c = ctrl(removal(), &without, sent);
            let mut a = after_snapshot(&set(&[]), ME, &c, c.members.as_ref().unwrap());
            note_removals(&mut a, &c);
            assert_eq!(a.removed, set(&["bob"]));
            assert!(!a.is_member("bob"));
        }
        let after = |known: &[&str], c: &GroupControl| {
            let mut a = after_snapshot(&set(known), ME, c, c.members.as_ref().unwrap());
            note_removals(&mut a, c);
            (a.is_member("bob"), a.removed.contains("bob"))
        };
        // Someone who joins later hears of it with the snapshot.
        assert_eq!(after(&[], &ctrl(GroupChange::Snapshot, &without, Some(&["bob"]))), (false, true));
        // Snapshots that do not mention it change nothing.
        assert_eq!(after(&["bob"], &ctrl(GroupChange::KeyRotated, &without, None)), (false, true));
        assert_eq!(after(&["bob"], &ctrl(GroupChange::KeyRotated, &without, Some(&[]))), (false, true));
        // An older client that let it in with the link does not bring it back for us.
        assert_eq!(after(&["bob"], &ctrl(GroupChange::KeyRotated, &with, None)), (false, true));
        // An explicit add does, from any client; so does the list of one that keeps removals.
        let add = || GroupChange::MembersAdded { accounts: vec!["bob".into()] };
        assert_eq!(after(&["bob"], &ctrl(add(), &with, None)), (true, false));
        assert_eq!(after(&["bob"], &ctrl(add(), &with, Some(&[]))), (true, false));
        assert_eq!(after(&["bob"], &ctrl(GroupChange::KeyRotated, &with, Some(&[]))), (true, false));
        // A ban that was lifted: not a member, but the link works again.
        let lifted = GroupControl { readmitted: vec!["bob".into()], ..ctrl(GroupChange::Snapshot, &without, Some(&[])) };
        assert_eq!(after(&["bob"], &lifted), (false, false));
        // Leaving is not a removal.
        assert_eq!(after(&[], &ctrl(GroupChange::Left, &without, Some(&[]))), (false, false));
        // A late removal does not undo a newer list that has the account again.
        let mut a = Attested::from_snapshot(9, &snap(&with));
        note_removals(&mut a, &ctrl(removal(), &without, None));
        assert!(a.is_member("bob") && a.removed.is_empty());
        // Our own place in the group is not ours to refuse.
        let c = ctrl(GroupChange::KeyRotated, &without, None);
        assert!(after_snapshot(&set(&[ME]), ME, &c, c.members.as_ref().unwrap()).is_member(ME));
    }

    /// Lists stored and messages sent before removals were kept still load, and an older
    /// client reads ours.
    #[test]
    fn removals_are_optional_in_stored_lists_and_messages() {
        let old: Attested = serde_json::from_str(r#"{"revision":3,"members":{"ana":"admin"}}"#).unwrap();
        assert!(old.removed.is_empty() && old.is_admin("ana"));
        assert!(!serde_json::to_string(&old).unwrap().contains("removed"));
        let msg = r#"{"group_id":"g","group_key":"","revision":1,"change":{"c":"snapshot"},"id":"i"}"#;
        let c: GroupControl = serde_json::from_str(msg).unwrap();
        assert!(c.removed.is_none() && c.readmitted.is_empty());
        // As a client from before reads them: the fields it does not know are skipped.
        #[derive(Deserialize)]
        struct OldAttested {
            revision: i64,
            members: BTreeMap<String, String>,
        }
        #[derive(Deserialize)]
        struct OldControl {
            change: GroupChange,
            members: Option<Vec<AttestedMember>>,
        }
        let mut new = old;
        new.remove_by_admin("bob");
        let read: OldAttested = serde_json::from_str(&serde_json::to_string(&new).unwrap()).unwrap();
        assert_eq!((read.revision, read.members.len()), (3, 1));
        let sent = GroupControl { readmitted: vec!["bob".into()], ..ctrl(GroupChange::Snapshot, &[("ana", "admin")], Some(&["eve"])) };
        let read: OldControl = serde_json::from_str(&serde_json::to_string(&sent).unwrap()).unwrap();
        assert!(matches!(read.change, GroupChange::Snapshot));
        assert_eq!(read.members.map(|m| m.len()), Some(1));
    }

    /// F-8bdbec5233: members added while we are in the group get the time they were added;
    /// the ones of the first list we knew have none (they were there before us).
    #[test]
    fn members_added_later_are_dated() {
        let list = |m: &[&str]| Attested { members: m.iter().map(|a| (a.to_string(), "member".to_string())).collect(), ..Default::default() };
        let mut since = BTreeMap::new();
        note_member_since(&mut since, None, &list(&[ME, "ana", "bob"]), 100);
        assert!(since.is_empty());
        note_member_since(&mut since, Some(&list(&[ME, "ana", "bob"])), &list(&[ME, "ana", "bob", "carol"]), 200);
        assert_eq!(since.get("carol"), Some(&200));
        assert_eq!(since.get("ana"), None);
        // Removed, then added again: the new time.
        note_member_since(&mut since, Some(&list(&[ME, "ana", "bob", "carol"])), &list(&[ME, "ana", "bob"]), 300);
        assert!(!since.contains_key("carol"));
        note_member_since(&mut since, Some(&list(&[ME, "ana", "bob"])), &list(&[ME, "ana", "bob", "carol"]), 400);
        assert_eq!(since.get("carol"), Some(&400));
    }
}
