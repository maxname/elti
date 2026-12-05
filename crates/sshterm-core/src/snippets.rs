//! Parameter expansion and per-host dependencies for saved SSH recipes.

use std::collections::{BTreeMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::exec::{self, HostOutcome, RunEvent, RunStop};
use crate::model::{
    Id, RecipeHostResult, RecipeHostState, RecipeResult, RecipeStep, SnippetPlan, SnippetTarget,
    now_ms,
};
use crate::ssh::SshContext;

pub const MAX_STEPS: usize = 24;
pub const MAX_PARAMETERS: usize = 32;
pub const MAX_RECIPE_HOSTS: usize = 100;
pub const MAX_VALUE_BYTES: usize = 4096;

pub type Values = BTreeMap<String, String>;

fn variables(script: &str) -> impl Iterator<Item = (usize, &str)> {
    script.match_indices('{').filter_map(|(index, _)| {
        let start = script[index..].strip_prefix("{{")?;
        let end = start
            .bytes()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == b'_')
            .count();
        let name = &start[..end];
        (name
            .as_bytes()
            .first()
            .is_some_and(|c| c.is_ascii_alphabetic() || *c == b'_')
            && start[end..].starts_with("}}"))
        .then_some((index, name))
    })
}

pub(crate) fn check_plan(
    script: &str,
    plan: &SnippetPlan,
    target: SnippetTarget,
    hosts: usize,
) -> Result<()> {
    if !plan.steps.is_empty()
        && (plan.steps.len() >= MAX_STEPS
            || hosts > MAX_RECIPE_HOSTS
            || target != SnippetTarget::ChosenHosts)
    {
        return Err(Error::coded(
            "recipeLimits",
            "a recipe needs chosen hosts and must fit the step and host limits",
            [],
        ));
    }
    let mut names = HashSet::new();
    for command in std::iter::once(script).chain(plan.steps.iter().map(|step| step.script.as_str()))
    {
        exec::check_command(command)?;
        if command.len() > 256 * 1024 {
            return Err(parameter_error());
        }
        names.extend(variables(command).map(|(_, name)| name));
    }
    if plan.parameters.len() > MAX_PARAMETERS
        || plan.parameters.iter().any(|(name, field)| {
            !names.contains(name.as_str())
                || name.len() > 64
                || !valid_value(&field.default_value)
                || field.hint.len() > MAX_VALUE_BYTES
        })
    {
        return Err(parameter_error());
    }
    Ok(())
}

pub(crate) fn parameter_error() -> Error {
    Error::coded(
        "snippetParametersInvalid",
        "the snippet parameters are invalid or too long",
        [],
    )
}

fn valid_value(value: &str) -> bool {
    value.len() <= MAX_VALUE_BYTES && !value.chars().any(char::is_control)
}

pub(crate) fn checked_values(plan: Option<&SnippetPlan>, values: &Values) -> Result<Values> {
    let Some(plan) = plan else {
        return if values.is_empty() {
            Ok(Values::new())
        } else {
            Err(parameter_error())
        };
    };
    if values
        .keys()
        .any(|name| !plan.parameters.contains_key(name))
    {
        return Err(parameter_error());
    }
    plan.parameters
        .iter()
        .map(|(name, field)| {
            let value = values
                .get(name)
                .filter(|value| !value.is_empty())
                .unwrap_or(&field.default_value);
            if value.is_empty() || !valid_value(value) {
                return Err(parameter_error());
            }
            Ok((name.clone(), value.clone()))
        })
        .collect()
}

fn expand(script: &str, values: &Values) -> Result<String> {
    let mut rendered = String::new();
    let mut end = 0;
    for (index, name) in variables(script) {
        let Some(value) = values.get(name) else {
            continue;
        };
        rendered.push_str(&script[end..index]);
        rendered.push_str(value);
        end = index + name.len() + 4;
        if rendered.len() > 256 * 1024 {
            return Err(parameter_error());
        }
    }
    rendered.push_str(&script[end..]);
    if rendered.len() > 256 * 1024 {
        return Err(parameter_error());
    }
    exec::check_command(&rendered)?;
    Ok(rendered)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipeRequest {
    pub run_id: Id,
    pub snippet_id: Id,
    pub revision: i64,
    pub host_ids: Vec<Id>,
    pub values: Values,
}

#[derive(Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RecipeEvent {
    StepStarted { index: usize, host_ids: Vec<Id> },
    Step { index: usize, event: RunEvent },
    Done { ms: u64 },
}

pub type RecipeSink = Arc<dyn Fn(RecipeEvent) + Send + Sync>;

/// A failed conditional step affects only the same host's next conditional
/// step. An unconditional step brings all chosen hosts back into the run.
pub async fn run_recipe(
    ctx: &SshContext,
    request: RecipeRequest,
    stop: &Arc<RunStop>,
    sink: RecipeSink,
) -> Result<()> {
    ctx.vault.ensure_unlocked()?;
    let snippet = ctx
        .vault
        .saved_snippet(request.snippet_id)
        .ok_or(Error::NotFound("snippet"))?;
    let plan = snippet
        .plan
        .as_ref()
        .filter(|plan| !plan.steps.is_empty())
        .filter(|_| snippet.updated_at == request.revision)
        .ok_or_else(recipe_changed)?;
    check_plan(
        &snippet.script,
        plan,
        snippet.runs_on,
        snippet.host_ids.len(),
    )?;
    let values = checked_values(Some(plan), &request.values)?;
    let targets: Vec<_> = ctx
        .vault
        .hosts()
        .into_iter()
        .filter(|host| snippet.host_ids.contains(&host.id) && request.host_ids.contains(&host.id))
        .map(|host| (host.id, host.label.chars().take(256).collect::<String>()))
        .collect();
    if targets.is_empty() || request.host_ids.len() > MAX_RECIPE_HOSTS {
        return Err(Error::coded(
            "recipeLimits",
            "a recipe needs chosen hosts and must fit the step and host limits",
            [],
        ));
    }
    let rendered: Vec<_> = std::iter::once(RecipeStep {
        script: snippet.script,
        requires_success: false,
    })
    .chain(plan.steps.iter().cloned())
    .map(|step| Ok((expand(&step.script, &values)?, step.requires_success)))
    .collect::<Result<_>>()?;

    // Share a fixed retention budget between hosts and steps. The run tab
    // receives the full bounded stream from the exec runner separately.
    let tail_limit = (128 * 1024 / (targets.len() * rendered.len())).min(512);
    let started = Instant::now();
    let mut result = RecipeResult {
        id: request.run_id,
        started_at: now_ms(),
        finished_at: None,
        stopped: false,
        steps: Vec::new(),
    };
    ctx.vault.begin_recipe(
        snippet.id,
        request.revision,
        targets.iter().map(|(id, _)| *id).collect(),
        values,
        result.clone(),
    )?;

    let mut passed = HashSet::new();
    for (index, (script, requires_success)) in rendered.into_iter().enumerate() {
        if stop.is_stopped() {
            break;
        }
        ctx.vault.ensure_unlocked()?;
        let picked: Vec<_> = targets
            .iter()
            .filter(|(id, _)| !requires_success || passed.contains(id))
            .map(|(id, _)| *id)
            .collect();
        sink(RecipeEvent::StepStarted {
            index,
            host_ids: picked.clone(),
        });
        let outcomes = Arc::new(Mutex::new(BTreeMap::<Id, HostCapture>::new()));
        let collect = Arc::clone(&outcomes);
        let send = Arc::clone(&sink);
        exec::run_on_hosts(
            ctx,
            &picked,
            &script,
            stop,
            Arc::new(move |event| {
                match &event {
                    RunEvent::Finished { host, outcome, .. } => {
                        let mut capture = collect.lock().unwrap_or_else(|e| e.into_inner());
                        capture.entry(*host).or_default().outcome = Some(classify(outcome));
                    }
                    RunEvent::Output { host, text, reset } => {
                        let mut capture = collect.lock().unwrap_or_else(|e| e.into_inner());
                        let tail = &mut capture.entry(*host).or_default().tail;
                        if *reset {
                            tail.clear();
                        }
                        tail.push_str(text);
                        if tail.len() > tail_limit {
                            let cut = tail.ceil_char_boundary(tail.len() - tail_limit);
                            tail.drain(..cut);
                        }
                    }
                    _ => {}
                }
                send(RecipeEvent::Step { index, event });
            }),
        )
        .await;
        {
            let mut outcomes = outcomes.lock().unwrap_or_else(|e| e.into_inner());
            passed.clear();
            result.steps.push(
                targets
                    .iter()
                    .map(|(id, label)| {
                        let capture = outcomes.remove(id).unwrap_or_default();
                        let (state, exit_code) = capture.outcome.unwrap_or_else(|| {
                            (
                                if picked.contains(id) {
                                    RecipeHostState::Failed
                                } else {
                                    RecipeHostState::Skipped
                                },
                                None,
                            )
                        });
                        if state == RecipeHostState::Succeeded {
                            passed.insert(*id);
                        }
                        RecipeHostResult {
                            host_id: *id,
                            label: label.clone(),
                            state,
                            exit_code,
                            output_tail: capture.tail,
                        }
                    })
                    .collect(),
            );
        }
        ctx.vault.save_recipe_result(snippet.id, &result)?;
    }
    result.stopped = stop.is_stopped();
    result.finished_at = Some(now_ms());
    ctx.vault.save_recipe_result(snippet.id, &result)?;
    sink(RecipeEvent::Done {
        ms: started.elapsed().as_millis() as u64,
    });
    Ok(())
}

pub(crate) fn recipe_changed() -> Error {
    Error::coded(
        "recipeChanged",
        "the saved recipe changed before it could run",
        [],
    )
}

#[derive(Default)]
struct HostCapture {
    outcome: Option<(RecipeHostState, Option<u32>)>,
    tail: String,
}

fn classify(outcome: &HostOutcome) -> (RecipeHostState, Option<u32>) {
    match outcome {
        HostOutcome::Exited { exit_code, .. } => (
            if *exit_code == Some(0) {
                RecipeHostState::Succeeded
            } else {
                RecipeHostState::Failed
            },
            *exit_code,
        ),
        HostOutcome::NotReached { .. } => (RecipeHostState::NotReached, None),
        HostOutcome::Failed { .. } => (RecipeHostState::Failed, None),
        HostOutcome::Stopped { .. } => (RecipeHostState::Stopped, None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::SnippetParameter;

    #[test]
    fn expands_configured_names_once_and_leaves_other_template_syntax() {
        let values = Values::from([
            ("name".into(), "{{other}}".into()),
            ("other".into(), "later".into()),
        ]);
        assert_eq!(
            expand("echo {{name}} {{other}} {{.Names}} {{{name}}}", &values).unwrap(),
            "echo {{other}} later {{.Names}} {{{other}}}"
        );
    }

    #[test]
    fn rejects_unknown_parameters_and_control_characters() {
        let mut plan = SnippetPlan::default();
        plan.parameters
            .insert("service".into(), SnippetParameter::default());
        let target = SnippetTarget::CurrentTerminal;
        assert!(check_plan("echo literal", &plan, target, 0).is_err());
        assert!(check_plan("echo {{service}}", &plan, target, 0).is_ok());
        let values = Values::from([("service".into(), "line\nbreak".into())]);
        assert!(checked_values(Some(&plan), &values).is_err());
        assert!(checked_values(Some(&plan), &Values::new()).is_err());
    }
}
