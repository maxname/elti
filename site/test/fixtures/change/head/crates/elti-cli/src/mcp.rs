#[derive(Debug, Deserialize, JsonSchema)]
struct ReadFile {
    /// Label or id of a shared host.
    host: String,
    /// The file.
    path: String,
}

#[tool_router]
impl Server {
    #[tool(
        description = "List the SSH hosts the user has shared with agents in Elti. Only these \
                       hosts can be used by the other tools.",
        annotations(title = "List shared hosts", read_only_hint = true)
    )]
    async fn list_hosts(&self) -> CallToolResult {
        todo!()
    }

    #[tool(
        description = "Read a text file on a shared host.",
        annotations(title = "Read a file on a host", read_only_hint = true)
    )]
    async fn read_file(&self, Parameters(args): Parameters<ReadFile>) -> CallToolResult {
        todo!()
    }

    #[tool(
        description = "Write a text file on a shared host.",
        annotations(title = "Write a file on a host", destructive_hint = true)
    )]
    async fn write_file(&self, Parameters(args): Parameters<ReadFile>) -> CallToolResult {
        todo!()
    }
}
