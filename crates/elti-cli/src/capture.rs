//! Bounded capture of a command's output.
//!
//! A command can print without end, and what comes back from a tool call has
//! to fit in a model's context. The beginning of the output says what was
//! run and the end says how it went, so both are kept and the middle is
//! dropped, with a note of how much.

use std::collections::VecDeque;

pub struct Capture {
    head: Vec<u8>,
    tail: VecDeque<u8>,
    /// Size of each of the two kept parts.
    half: usize,
    total: usize,
}

impl Capture {
    /// Keeps at most `limit` bytes.
    pub fn new(limit: usize) -> Self {
        Self {
            head: Vec::new(),
            tail: VecDeque::new(),
            half: limit / 2,
            total: 0,
        }
    }

    pub fn push(&mut self, bytes: &[u8]) {
        self.total += bytes.len();
        let room = self.half - self.head.len();
        let (first, rest) = bytes.split_at(room.min(bytes.len()));
        self.head.extend_from_slice(first);
        self.tail.extend(rest);
        let excess = self.tail.len().saturating_sub(self.half);
        self.tail.drain(..excess);
    }

    pub fn is_empty(&self) -> bool {
        self.total == 0
    }

    /// What was kept, as text. Bytes that are not UTF-8 (and a character cut
    /// in two at the gap) show as replacement characters.
    pub fn text(&self) -> String {
        let dropped = self.total - self.head.len() - self.tail.len();
        let mut text = String::from_utf8_lossy(&self.head).into_owned();
        if dropped > 0 {
            if !text.ends_with('\n') {
                text.push('\n');
            }
            text.push_str(&format!("[... {dropped} bytes left out here ...]\n"));
        }
        let tail: Vec<u8> = self.tail.iter().copied().collect();
        text.push_str(&String::from_utf8_lossy(&tail));
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_short_output_whole() {
        let mut capture = Capture::new(16);
        assert!(capture.is_empty());
        capture.push(b"hello ");
        capture.push(b"world");
        assert!(!capture.is_empty());
        assert_eq!(capture.text(), "hello world");
    }

    #[test]
    fn keeps_both_ends_of_long_output() {
        let mut capture = Capture::new(8);
        // Fed in uneven pieces, as output arrives.
        for piece in ["ab", "cdefg", "hijklmnopqrstuvw", "xyz"] {
            capture.push(piece.as_bytes());
        }
        assert_eq!(
            capture.text(),
            "abcd\n[... 18 bytes left out here ...]\nwxyz"
        );
    }

    #[test]
    fn output_of_exactly_the_limit_is_not_marked() {
        let mut capture = Capture::new(8);
        capture.push(b"12345678");
        assert_eq!(capture.text(), "12345678");
    }
}
