//! Ports for the unit tests that no other test, here or in another run going
//! on at the same time, is handed: the scheme `free_port` in
//! `tests/live_sshd.rs` uses, which these share their pool of blocks with.
//!
//! A port from `bind(…:0)` is free again once it is let go of, and the kernel
//! may then hand the very same port to any other `bind(…:0)` (another test's
//! listener, a test server) or to an outgoing connection. A test that frees a
//! port and expects to find it free lost it that way under load. These ports
//! come from below the range the kernel hands out by itself (Linux
//! 32768–60999, macOS and Windows 49152–65535). Each run takes a block of
//! them for itself by holding its first port while it runs and hands out each
//! of the rest once.
//!
//! A program that keeps to no such scheme can still take any port of the
//! block once it is free. So a port is not probed and let go here, to be
//! opened again by the caller: the caller opens it, keeps what it opened for
//! as long as it needs the port, and asks for the next port if another
//! program holds this one.
//!
//! The live tests cannot use this module (it is test-only), so the scheme is
//! written out twice: a change here belongs in `free_port` there too.

use std::net::TcpListener;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU16, Ordering};

const FIRST: u16 = 20_000;
const BLOCK: u16 = 200;
const BLOCKS: u16 = 60;

/// A port of this run's block that no other caller here is handed. It is not
/// opened here: another program may hold it, and then the caller takes the
/// next.
pub(crate) fn claimed_port() -> u16 {
    static OURS: OnceLock<(u16, TcpListener)> = OnceLock::new();
    static NEXT: AtomicU16 = AtomicU16::new(1);
    let (base, _held) = OURS.get_or_init(|| {
        (0..BLOCKS)
            .map(|block| FIRST + block * BLOCK)
            .find_map(|base| Some((base, TcpListener::bind(("127.0.0.1", base)).ok()?)))
            .expect("every block of test ports is taken")
    });
    let n = NEXT.fetch_add(1, Ordering::SeqCst);
    assert!(n < BLOCK, "this run used up its block of test ports");
    base + n
}

mod tests {
    use super::*;

    #[test]
    fn ports_are_handed_out_once_from_outside_the_kernels_own_range() {
        let ports: Vec<u16> = (0..5).map(|_| claimed_port()).collect();
        let mut unique = ports.clone();
        unique.sort_unstable();
        unique.dedup();
        assert_eq!(unique.len(), ports.len(), "{ports:?}");
        assert!(
            ports.iter().all(|&p| (FIRST..32_768).contains(&p)),
            "{ports:?}"
        );
    }
}
