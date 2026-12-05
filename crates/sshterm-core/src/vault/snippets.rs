use super::*;
use crate::snippets::{Values, checked_values, recipe_changed};

impl Vault {
    pub(crate) fn saved_snippet(&self, id: Id) -> Option<Snippet> {
        self.data()
            .snippets
            .iter()
            .find(|snippet| snippet.id == id)
            .cloned()
    }

    /// Records a normal snippet run and replaces its remembered inputs when supplied.
    pub fn record_snippet_parameters(
        &self,
        id: Id,
        host_ids: Vec<Id>,
        values: Option<Values>,
    ) -> Result<Snippet> {
        self.mutate(|data| {
            let host_ids = known_hosts(&data.hosts, host_ids);
            let snippet = snippet_mut(data, id)?;
            if let Some(values) = values {
                snippet.parameter_values = checked_values(snippet.plan.as_ref(), &values)?;
            }
            snippet.last_run_at = Some(now_ms());
            snippet.last_run_host_ids = host_ids;
            Ok(snippet.clone())
        })
    }

    pub(crate) fn begin_recipe(
        &self,
        id: Id,
        revision: i64,
        hosts: Vec<Id>,
        values: Values,
        result: RecipeResult,
    ) -> Result<()> {
        self.mutate(|data| {
            let snippet = snippet_mut(data, id)?;
            if snippet.updated_at != revision {
                return Err(recipe_changed());
            }
            snippet.parameter_values = values;
            snippet.last_run_at = Some(result.started_at);
            snippet.last_run_host_ids = hosts;
            snippet.recipe_history.retain(|run| run.id != result.id);
            snippet.recipe_history.insert(0, result);
            snippet.recipe_history.truncate(5);
            Ok(())
        })
    }

    pub(crate) fn save_recipe_result(&self, id: Id, result: &RecipeResult) -> Result<()> {
        self.mutate(|data| {
            // Concurrent runs update their own rows. A deleted snippet or
            // a result aged out of history does not come back.
            if let Some(saved) = data
                .snippets
                .iter_mut()
                .find(|s| s.id == id)
                .and_then(|snippet| {
                    snippet
                        .recipe_history
                        .iter_mut()
                        .find(|saved| saved.id == result.id)
                })
            {
                *saved = result.clone();
            }
            Ok(())
        })
    }
}

fn snippet_mut(data: &mut VaultData, id: Id) -> Result<&mut Snippet> {
    data.snippets
        .iter_mut()
        .find(|s| s.id == id)
        .ok_or(Error::NotFound("snippet"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::keystore::MemoryKeyStore;

    #[test]
    fn keeps_recipe_history_and_values_when_the_vault_reopens() {
        let path = std::env::temp_dir().join(format!("elti-recipe-{}", Id::new_v4()));
        let keys = MemoryKeyStore::default();
        let mut values = Values::new();
        values.insert("service".into(), "nginx".into());
        let snippet = {
            let vault = Vault::open(&path, &keys).unwrap();
            let saved = vault
                .save_snippet(SnippetInput {
                    id: None,
                    name: "Service".into(),
                    script: "echo {{service}}".into(),
                    plan: Some(SnippetPlan {
                        parameters: [("service".into(), SnippetParameter::default())].into(),
                        steps: Vec::new(),
                    }),
                    runs_on: SnippetTarget::CurrentTerminal,
                    host_ids: Vec::new(),
                    ask_before_running: true,
                })
                .unwrap();
            for index in 0..6 {
                let mut run = RecipeResult {
                    id: Id::new_v4(),
                    started_at: index,
                    finished_at: None,
                    stopped: false,
                    steps: Vec::new(),
                };
                vault
                    .begin_recipe(
                        saved.id,
                        saved.updated_at,
                        Vec::new(),
                        values.clone(),
                        run.clone(),
                    )
                    .unwrap();
                run.finished_at = Some(index + 1);
                vault.save_recipe_result(saved.id, &run).unwrap();
            }
            saved.id
        };
        let persisted = Vault::open(&path, &keys)
            .unwrap()
            .snapshot()
            .snippets
            .pop()
            .unwrap();
        assert_eq!(persisted.id, snippet);
        assert_eq!(persisted.parameter_values, values);
        assert_eq!(persisted.recipe_history.len(), 5);
        assert_eq!(persisted.recipe_history[0].finished_at, Some(6));
        std::fs::remove_dir_all(path).unwrap();
    }
}
