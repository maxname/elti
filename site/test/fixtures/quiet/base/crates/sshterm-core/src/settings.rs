impl Settings {
    /// The same settings with every number in its range.
    pub fn normalised(mut self) -> Self {
        let t = &mut self.terminal;
        t.font_size = t.font_size.clamp(9, 28);
        t.scrollback = t.scrollback.min(100_000);
        self
    }
}
