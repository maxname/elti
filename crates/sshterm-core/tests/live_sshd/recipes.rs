use super::*;

#[tokio::test(flavor = "multi_thread")]
async fn recipe_uses_the_previous_exit_per_host_and_keeps_each_result() {
    use sshterm_core::model::{
        RecipeHostState, RecipeStep, SnippetInput, SnippetParameter, SnippetPlan, SnippetTarget,
    };
    use sshterm_core::snippets::{RecipeEvent, RecipeRequest, Values, run_recipe};

    let Some(env) = Env::start().await else {
        return;
    };
    let other = Env::start().await.unwrap();
    std::fs::write(other.dir.join("authorized_keys"), &env.authorized_key).unwrap();
    let first = env.core.vault.host(env.host).unwrap();
    let second = env
        .core
        .vault
        .save_host(HostInput {
            id: None,
            label: "second".into(),
            address: first.address,
            port: other.port,
            username: first.username,
            password: SecretChange::Keep,
            key_id: first.key_id,
            group_id: None,
            jump_host_id: None,
            tags: Vec::new(),
            color: None,
            agent_access: false,
            forward_agent: None,
            agent_socket: None,
            containers_sudo: None,
        })
        .unwrap();
    let snippet = env
        .core
        .vault
        .save_snippet(SnippetInput {
            id: None,
            name: "Check two hosts".into(),
            script: r#"test "${SSH_CONNECTION##* }" = "{{selected_port}}""#.into(),
            runs_on: SnippetTarget::ChosenHosts,
            host_ids: vec![env.host, second.id],
            ask_before_running: true,
            plan: Some(SnippetPlan {
                parameters: [("selected_port".into(), SnippetParameter::default())].into(),
                steps: vec![
                    RecipeStep {
                        script: "printf 'checked\n'".into(),
                        requires_success: true,
                    },
                    RecipeStep {
                        script: "printf 'done\n'".into(),
                        requires_success: false,
                    },
                ],
            }),
        })
        .unwrap();

    let values = Values::from([("selected_port".into(), env.port.to_string())]);
    let request = RecipeRequest {
        run_id: Id::new_v4(),
        snippet_id: snippet.id,
        revision: snippet.updated_at,
        host_ids: snippet.host_ids.clone(),
        values: values.clone(),
    };
    let events = Arc::new(Mutex::new(Vec::new()));
    let record = Arc::clone(&events);
    run_recipe(
        &env.core.ssh(),
        request,
        &Arc::new(exec::RunStop::default()),
        Arc::new(move |event| record.lock().unwrap().push(event)),
    )
    .await
    .unwrap();

    let saved = env.core.vault.snapshot().snippets.pop().unwrap();
    assert_eq!(saved.parameter_values, values);
    let history = &saved.recipe_history[0];
    assert!(history.finished_at.is_some());
    let outcome = |step: usize, host| {
        history.steps[step]
            .iter()
            .find(|row| row.host_id == host)
            .unwrap()
            .state
    };
    assert_eq!(outcome(0, env.host), RecipeHostState::Succeeded);
    assert_eq!(outcome(0, second.id), RecipeHostState::Failed);
    assert_eq!(outcome(1, env.host), RecipeHostState::Succeeded);
    assert_eq!(outcome(1, second.id), RecipeHostState::Skipped);
    assert_eq!(outcome(2, second.id), RecipeHostState::Succeeded);
    assert!(events.lock().unwrap().iter().any(|event| matches!(
        event, RecipeEvent::Step { index: 1, event: exec::RunEvent::Output { host, text, .. }}
            if *host == env.host && text.contains("checked")
    )));
}
