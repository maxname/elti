//! What one device knows of the synced records (a [`Replica`]), and how two
//! of them come together.
//!
//! Every record is an [`Object`] of named fields. Each field remembers who
//! wrote it last and when ([`Stamp`]): the time of a hybrid logical clock
//! ([`Hlc`]), the device, and how many writes that device had made. Two
//! replicas merge field by field, the later stamp winning. That order is
//! total, so merging is commutative, associative and idempotent: devices
//! that have seen the same writes hold the same records, whatever order the
//! writes reached them in, however often a storage hands the same file over.
//!
//! The clock moves past every time it has seen, so a write made after seeing
//! another always wins over it. Two writes made without seeing each other
//! (each device's version vector, [`Replica::seen`], says which) are a
//! conflict: the later one still wins, and the other is put in the journal
//! ([`Conflict`]) rather than lost without a word.
//!
//! A deletion is a field too ([`DELETED`]), and blanks the others: a
//! tombstone that keeps the record's id, so that a device that had not heard
//! of the deletion does not bring the record back. A deletion wins over an
//! edit made at the same time; the edit goes to the journal.

use std::cmp::Ordering;
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

pub type DeviceId = Uuid;

/// The field that marks a record deleted.
pub const DELETED: &str = "~deleted";

/// A hybrid logical clock: milliseconds of the wall clock, and a counter for
/// writes within the same millisecond or while the wall clock is behind a
/// time already seen.
#[derive(
    Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize,
)]
pub struct Hlc {
    pub ms: i64,
    pub n: u32,
}

impl Hlc {
    /// The time of the next write, at wall clock `now`: after `self` even
    /// when the wall clock is behind it.
    pub fn next(self, now: i64) -> Hlc {
        if now > self.ms {
            Hlc { ms: now, n: 0 }
        } else {
            Hlc {
                ms: self.ms,
                n: self.n.saturating_add(1),
            }
        }
    }
}

/// Who wrote a field's value, when, and the how-many-th write of that
/// device it was.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Stamp {
    pub hlc: Hlc,
    pub device: DeviceId,
    pub seq: u64,
}

impl Ord for Stamp {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.hlc, self.device, self.seq).cmp(&(other.hlc, other.device, other.seq))
    }
}

impl PartialOrd for Stamp {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Field {
    /// `null` where the value was cleared (a deletion clears them all).
    pub value: Value,
    pub stamp: Stamp,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Object {
    /// What it is: "host", "key", "settings"… (`super::records`).
    pub kind: String,
    pub fields: BTreeMap<String, Field>,
}

impl Object {
    pub fn is_deleted(&self) -> bool {
        self.fields
            .get(DELETED)
            .is_some_and(|f| f.value == Value::Bool(true))
    }

    /// The values of its fields, without the deletion mark.
    pub fn values(&self) -> BTreeMap<String, Value> {
        self.fields
            .iter()
            .filter(|(name, _)| name.as_str() != DELETED)
            .map(|(name, field)| (name.clone(), field.value.clone()))
            .collect()
    }

    pub fn value(&self, name: &str) -> Option<&Value> {
        self.fields.get(name).map(|f| &f.value)
    }

    /// The latest stamp of any of its fields.
    fn latest(&self) -> Option<Stamp> {
        self.fields.values().map(|f| f.stamp).max()
    }
}

/// Two writes of the same field that did not see each other. Both values
/// are kept here; the record has the one that won.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    pub object: Uuid,
    pub kind: String,
    /// [`DELETED`] where a deletion met an edit; the deletion won.
    pub field: String,
    pub kept: Value,
    pub kept_stamp: Stamp,
    pub lost: Value,
    pub lost_stamp: Stamp,
}

/// Every record one device knows, and what it has seen of each device's writes.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Replica {
    pub objects: BTreeMap<Uuid, Object>,
    /// The version vector: for each device, how many of its writes are in here.
    pub seen: BTreeMap<DeviceId, u64>,
    /// The latest time written or seen; the next write comes after it.
    pub clock: Hlc,
}

impl Replica {
    /// Whether the write `stamp` names is in this replica (or was
    /// overwritten in it).
    pub fn has_seen(&self, stamp: &Stamp) -> bool {
        self.seen.get(&stamp.device).copied().unwrap_or(0) >= stamp.seq
    }

    fn stamp(&mut self, device: DeviceId, now: i64) -> Stamp {
        let seq = self.seen.entry(device).or_default();
        *seq += 1;
        self.clock = self.clock.next(now);
        Stamp {
            hlc: self.clock,
            device,
            seq: *seq,
        }
    }

    /// Writes the fields of a record made or changed on `device`, the ones
    /// whose value differs from what the replica has. A deleted record that
    /// is written comes back. Returns how many fields were written.
    pub fn write(
        &mut self,
        device: DeviceId,
        now: i64,
        id: Uuid,
        kind: &str,
        values: impl IntoIterator<Item = (String, Value)>,
    ) -> usize {
        let mut changes: Vec<(String, Value)> = Vec::new();
        let current = self.objects.get(&id);
        if current.is_some_and(Object::is_deleted) {
            changes.push((DELETED.to_owned(), Value::Bool(false)));
        }
        for (name, value) in values {
            if name == DELETED {
                continue;
            }
            if current.and_then(|o| o.value(&name)) != Some(&value) {
                changes.push((name, value));
            }
        }
        let written = changes.len();
        for (name, value) in changes {
            let stamp = self.stamp(device, now);
            let object = self.objects.entry(id).or_insert_with(|| Object {
                kind: kind.to_owned(),
                fields: BTreeMap::new(),
            });
            object.fields.insert(name, Field { value, stamp });
        }
        written
    }

    /// Deletes a record on `device`: marks it and clears its values. A record
    /// the replica does not have, or has deleted, is left as it is.
    pub fn delete(&mut self, device: DeviceId, now: i64, id: Uuid) -> bool {
        let Some(object) = self.objects.get(&id) else {
            return false;
        };
        if object.is_deleted() {
            return false;
        }
        let clear: Vec<String> = object
            .fields
            .iter()
            .filter(|(name, f)| name.as_str() != DELETED && !f.value.is_null())
            .map(|(name, _)| name.clone())
            .collect();
        for name in clear.into_iter().chain([DELETED.to_owned()]) {
            let value = if name == DELETED {
                Value::Bool(true)
            } else {
                Value::Null
            };
            let stamp = self.stamp(device, now);
            if let Some(object) = self.objects.get_mut(&id) {
                object.fields.insert(name, Field { value, stamp });
            }
        }
        true
    }

    /// Takes in what `other` knows. Returns the conflicts found on the way:
    /// the same ones whichever replica is merged into which.
    pub fn merge(&mut self, other: &Replica) -> Vec<Conflict> {
        let mut conflicts = Vec::new();
        for (id, theirs) in &other.objects {
            let Some(ours) = self.objects.get_mut(id) else {
                self.objects.insert(*id, theirs.clone());
                continue;
            };
            // A kind is never changed by a write; two kinds for one id would
            // come from a damaged replica. The same one either way round.
            if theirs.kind > ours.kind {
                ours.kind = theirs.kind.clone();
            }
            let mut found: Vec<Conflict> = Vec::new();
            for (name, field) in &theirs.fields {
                let Some(mine) = ours.fields.get(name) else {
                    ours.fields.insert(name.clone(), field.clone());
                    continue;
                };
                if mine.stamp == field.stamp {
                    continue;
                }
                let concurrent =
                    !seen_in(&self.seen, &field.stamp) && !seen_in(&other.seen, &mine.stamp);
                if concurrent && mine.value != field.value {
                    let (kept, lost) = if field.stamp > mine.stamp {
                        (field, mine)
                    } else {
                        (mine, field)
                    };
                    found.push(Conflict {
                        object: *id,
                        kind: ours.kind.clone(),
                        field: name.clone(),
                        kept: kept.value.clone(),
                        kept_stamp: kept.stamp,
                        lost: lost.value.clone(),
                        lost_stamp: lost.stamp,
                    });
                }
                if field.stamp > mine.stamp {
                    ours.fields.insert(name.clone(), field.clone());
                }
            }
            match deletion_conflict(id, ours, &found) {
                Some(one) => conflicts.push(one),
                None => conflicts.extend(found),
            }
        }
        for (device, seq) in &other.seen {
            let mine = self.seen.entry(*device).or_default();
            *mine = (*mine).max(*seq);
        }
        self.clock = self.clock.max(other.clock);
        // Kinds settled after the fields: conflicts found before a kind was
        // corrected still name the same kind either way round.
        for conflict in &mut conflicts {
            if let Some(object) = self.objects.get(&conflict.object) {
                conflict.kind = object.kind.clone();
            }
        }
        conflicts
    }

    /// The records that are not deleted, by id.
    pub fn live(&self) -> impl Iterator<Item = (&Uuid, &Object)> {
        self.objects.iter().filter(|(_, o)| !o.is_deleted())
    }
}

fn seen_in(seen: &BTreeMap<DeviceId, u64>, stamp: &Stamp) -> bool {
    seen.get(&stamp.device).copied().unwrap_or(0) >= stamp.seq
}

/// One conflict for a deletion that met an edit, in place of one for each
/// field the deletion blanked. `None` when no deletion is involved. Made from
/// the merged record and the conflicts alone, so it is the same whichever
/// replica was merged into which.
fn deletion_conflict(id: &Uuid, merged: &Object, found: &[Conflict]) -> Option<Conflict> {
    if found.is_empty() || !merged.is_deleted() {
        return None;
    }
    let deletion = merged.fields.get(DELETED)?.stamp;
    // The edit that met it: the latest value written among the conflicting
    // fields (the deletion only wrote blanks).
    let (field, stamp) = found
        .iter()
        .flat_map(|c| {
            [
                (&c.kept, c.kept_stamp, &c.field),
                (&c.lost, c.lost_stamp, &c.field),
            ]
        })
        .filter(|(value, _, field)| field.as_str() != DELETED && !value.is_null())
        .map(|(_, stamp, field)| (field, stamp))
        .max_by_key(|(_, stamp)| *stamp)?;
    Some(Conflict {
        object: *id,
        kind: merged.kind.clone(),
        field: DELETED.to_owned(),
        kept: Value::Bool(true),
        kept_stamp: deletion,
        lost: Value::String(field.clone()),
        lost_stamp: stamp,
    })
}

impl Replica {
    /// The latest write in the replica, to say when it last changed.
    pub fn latest(&self) -> Option<Stamp> {
        self.objects.values().filter_map(Object::latest).max()
    }

    /// Forgets the deleted records each of whose writes `everyone_saw`:
    /// every device still in the sync has the deletion, so none can bring
    /// the record back, and none needs the tombstone to keep it away. A
    /// device that merges an older replica with the tombstone in takes it
    /// in again, and forgets it again; the outcome is the same. Returns how
    /// many were forgotten.
    pub fn forget_deleted(&mut self, everyone_saw: impl Fn(&Stamp) -> bool) -> usize {
        let before = self.objects.len();
        self.objects.retain(|_, object| {
            !(object.is_deleted() && object.fields.values().all(|f| everyone_saw(&f.stamp)))
        });
        before - self.objects.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn device(n: u8) -> DeviceId {
        Uuid::from_u128(0xd000 + n as u128)
    }

    fn object(n: u8) -> Uuid {
        Uuid::from_u128(0x0b00 + n as u128)
    }

    #[derive(Debug, Clone)]
    enum Op {
        Write {
            device: u8,
            object: u8,
            field: u8,
            value: u8,
        },
        Delete {
            device: u8,
            object: u8,
        },
        /// `into` takes in what `from` knows.
        Merge {
            into: u8,
            from: u8,
        },
    }

    fn op() -> impl Strategy<Value = Op> {
        prop_oneof![
            5 => (0..3u8, 0..4u8, 0..3u8, 0..4u8).prop_map(|(device, object, field, value)| Op::Write { device, object, field, value }),
            1 => (0..3u8, 0..4u8).prop_map(|(device, object)| Op::Delete { device, object }),
            3 => (0..3u8, 0..3u8).prop_map(|(into, from)| Op::Merge { into, from }),
        ]
    }

    /// Three devices doing what the ops say, with wall clocks that disagree
    /// and sometimes run backwards.
    fn play(ops: &[Op], skews: [i64; 3]) -> [Replica; 3] {
        let mut replicas: [Replica; 3] = Default::default();
        for (step, op) in ops.iter().enumerate() {
            let now = |d: u8| 1_000 + (step as i64) * 7 + skews[d as usize];
            match op {
                Op::Write {
                    device: d,
                    object: o,
                    field,
                    value,
                } => {
                    replicas[*d as usize].write(
                        device(*d),
                        now(*d),
                        object(*o),
                        "host",
                        [(format!("f{field}"), Value::from(*value))],
                    );
                }
                Op::Delete {
                    device: d,
                    object: o,
                } => {
                    replicas[*d as usize].delete(device(*d), now(*d), object(*o));
                }
                Op::Merge { into, from } => {
                    let theirs = replicas[*from as usize].clone();
                    replicas[*into as usize].merge(&theirs);
                }
            }
        }
        replicas
    }

    fn merged(a: &Replica, b: &Replica) -> (Replica, Vec<Conflict>) {
        let mut out = a.clone();
        let found = out.merge(b);
        (out, found)
    }

    fn sorted(mut conflicts: Vec<Conflict>) -> Vec<Conflict> {
        conflicts.sort_by_key(|c| (c.object, c.field.clone(), c.kept_stamp, c.lost_stamp));
        conflicts
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(400))]

        #[test]
        fn merging_is_commutative(ops in prop::collection::vec(op(), 0..60), skews in prop::array::uniform3(-50i64..50)) {
            let [a, b, _] = play(&ops, skews);
            let (ab, found_ab) = merged(&a, &b);
            let (ba, found_ba) = merged(&b, &a);
            prop_assert_eq!(&ab, &ba);
            // The same conflicts found, whichever way round.
            prop_assert_eq!(sorted(found_ab), sorted(found_ba));
        }

        #[test]
        fn merging_is_idempotent(ops in prop::collection::vec(op(), 0..60), skews in prop::array::uniform3(-50i64..50)) {
            let [a, b, _] = play(&ops, skews);
            let (aa, found) = merged(&a, &a);
            prop_assert_eq!(&aa, &a);
            prop_assert!(found.is_empty());
            // The same snapshot handed over twice changes nothing the second time.
            let (ab, _) = merged(&a, &b);
            let (abb, again) = merged(&ab, &b);
            prop_assert_eq!(&abb, &ab);
            prop_assert!(again.is_empty());
        }

        #[test]
        fn merging_is_associative(ops in prop::collection::vec(op(), 0..60), skews in prop::array::uniform3(-50i64..50)) {
            let [a, b, c] = play(&ops, skews);
            let (ab, _) = merged(&a, &b);
            let (ab_c, _) = merged(&ab, &c);
            let (bc, _) = merged(&b, &c);
            let (a_bc, _) = merged(&a, &bc);
            prop_assert_eq!(ab_c, a_bc);
        }

        #[test]
        fn devices_that_saw_the_same_writes_hold_the_same_records(ops in prop::collection::vec(op(), 0..60), skews in prop::array::uniform3(-50i64..50)) {
            let [mut a, mut b, mut c] = play(&ops, skews);
            for _ in 0..2 {
                a.merge(&b.clone());
                a.merge(&c.clone());
                b.merge(&a.clone());
                c.merge(&a.clone());
            }
            prop_assert_eq!(&a, &b);
            prop_assert_eq!(&b, &c);
        }

        #[test]
        fn a_write_made_after_seeing_another_wins_without_a_conflict(value in 0..100u8, skew in -1_000i64..1_000) {
            let mut a = Replica::default();
            a.write(device(0), 5_000, object(0), "host", [("port".to_owned(), Value::from(22))]);
            let mut b = Replica::default();
            b.merge(&a);
            // B's wall clock may be far behind A's: it writes later all the same.
            b.write(device(1), 5_000 + skew, object(0), "host", [("port".to_owned(), Value::from(value))]);
            let found = a.merge(&b);
            prop_assert!(found.is_empty());
            prop_assert_eq!(a.objects[&object(0)].value("port"), Some(&Value::from(value)));
        }
    }

    #[test]
    fn concurrent_edits_of_one_field_keep_the_later_and_journal_the_other() {
        let mut a = Replica::default();
        a.write(
            device(0),
            10,
            object(0),
            "host",
            [
                ("port".to_owned(), Value::from(22)),
                ("label".to_owned(), Value::from("web")),
            ],
        );
        let mut b = a.clone();
        a.write(
            device(0),
            20,
            object(0),
            "host",
            [("port".to_owned(), Value::from(2222))],
        );
        b.write(
            device(1),
            30,
            object(0),
            "host",
            [("port".to_owned(), Value::from(2200))],
        );
        // Different fields edited at once are not a conflict.
        b.write(
            device(1),
            31,
            object(0),
            "host",
            [("user".to_owned(), Value::from("deploy"))],
        );
        let found = a.merge(&b);
        assert_eq!(found.len(), 1);
        let c = &found[0];
        assert_eq!(
            (c.field.as_str(), &c.kept, &c.lost),
            ("port", &Value::from(2200), &Value::from(2222))
        );
        assert_eq!(
            (c.kept_stamp.device, c.lost_stamp.device),
            (device(1), device(0))
        );
        let host = &a.objects[&object(0)];
        assert_eq!(host.value("port"), Some(&Value::from(2200)));
        assert_eq!(host.value("user"), Some(&Value::from("deploy")));
        assert_eq!(host.value("label"), Some(&Value::from("web")));
    }

    #[test]
    fn a_deletion_wins_over_an_edit_made_at_the_same_time_and_says_so_once() {
        let mut a = Replica::default();
        a.write(
            device(0),
            10,
            object(0),
            "host",
            [
                ("port".to_owned(), Value::from(22)),
                ("label".to_owned(), Value::from("web")),
            ],
        );
        let mut b = a.clone();
        assert!(a.delete(device(0), 20, object(0)));
        assert!(!a.delete(device(0), 21, object(0)), "deleted twice");
        b.write(
            device(1),
            30,
            object(0),
            "host",
            [("port".to_owned(), Value::from(2222))],
        );
        let found = b.clone().merge(&a);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].field, DELETED);
        assert_eq!(found[0].lost, Value::from("port"));
        assert_eq!(found[0].lost_stamp.device, device(1));
        a.merge(&b);
        let host = &a.objects[&object(0)];
        assert!(host.is_deleted());
        assert_eq!(
            host.value("label"),
            Some(&Value::Null),
            "a deletion blanks the values"
        );
        assert_eq!(a.live().count(), 0);
    }

    #[test]
    fn a_record_written_again_after_its_deletion_comes_back() {
        let mut a = Replica::default();
        a.write(
            device(0),
            10,
            object(0),
            "host",
            [("port".to_owned(), Value::from(22))],
        );
        a.delete(device(0), 11, object(0));
        a.write(
            device(0),
            12,
            object(0),
            "host",
            [("port".to_owned(), Value::from(22))],
        );
        assert!(!a.objects[&object(0)].is_deleted());
        assert_eq!(a.objects[&object(0)].value("port"), Some(&Value::from(22)));
    }

    #[test]
    fn writing_what_is_there_writes_nothing() {
        let mut a = Replica::default();
        assert_eq!(
            a.write(
                device(0),
                10,
                object(0),
                "host",
                [("port".to_owned(), Value::from(22))]
            ),
            1
        );
        assert_eq!(
            a.write(
                device(0),
                11,
                object(0),
                "host",
                [("port".to_owned(), Value::from(22))]
            ),
            0
        );
        assert_eq!(a.seen[&device(0)], 1);
        assert!(!a.delete(device(0), 12, object(9)), "nothing to delete");
    }

    #[test]
    fn the_clock_goes_on_when_the_wall_clock_goes_back() {
        let t = Hlc::default().next(100);
        assert_eq!(t, Hlc { ms: 100, n: 0 });
        assert_eq!(t.next(50), Hlc { ms: 100, n: 1 });
        assert_eq!(t.next(100), Hlc { ms: 100, n: 1 });
        assert_eq!(t.next(101), Hlc { ms: 101, n: 0 });
    }
}
