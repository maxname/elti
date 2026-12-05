use super::*;
use std::collections::{BTreeSet, HashMap};
type Vars = BTreeMap<String, String>;
#[derive(Default)]
struct Group {
    vars: Vars,
    hosts: BTreeMap<String, Vars>,
    children: BTreeSet<String>,
}
fn allowed(key: &str) -> bool {
    matches!(key, "ansible_host" | "ansible_user" | "ansible_port")
}
fn vars(value: &Value) -> Vars {
    value
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(k, _)| allowed(k))
        .map(|(k, v)| (k.clone(), string(v)))
        .collect()
}
fn yaml(
    group: &str,
    node: &Value,
    groups: &mut BTreeMap<String, Group>,
    depth: usize,
) -> Result<()> {
    if depth > 32 {
        return Err(invalid());
    }
    let g = groups.entry(group.into()).or_default();
    if node.is_null() {
        return Ok(());
    }
    if !node.is_object() {
        return Err(invalid());
    }
    g.vars.extend(vars(&node["vars"]));
    if let Some(hosts) = node["hosts"].as_object() {
        for (k, v) in hosts {
            g.hosts.entry(k.clone()).or_default().extend(vars(v));
        }
    } else if !node["hosts"].is_null() {
        return Err(invalid());
    }
    if let Some(children) = node["children"].as_object() {
        g.children.extend(children.keys().cloned());
        for (k, v) in children {
            yaml(k, v, groups, depth + 1)?;
        }
    }
    Ok(())
}
fn ini(text: &str, groups: &mut BTreeMap<String, Group>) -> Result<()> {
    let mut section = "ungrouped";
    let mut mode = "hosts";
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with(['#', ';']) {
            continue;
        }
        if let Some(header) = line.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            (section, mode) = header.split_once(':').unwrap_or((header, "hosts"));
            continue;
        }
        let g = groups.entry(section.into()).or_default();
        match mode {
            "vars" => {
                let (k, v) = line.split_once('=').ok_or_else(invalid)?;
                if allowed(k.trim()) {
                    g.vars
                        .insert(k.trim().into(), v.trim().trim_matches(['\'', '"']).into());
                }
            }
            "children" => {
                g.children
                    .insert(line.split_whitespace().next().unwrap_or_default().into());
            }
            "hosts" => {
                let words = shlex::split(line).ok_or_else(invalid)?;
                let Some(alias) = words.first() else {
                    continue;
                };
                let host = g.hosts.entry(alias.clone()).or_default();
                for pair in &words[1..] {
                    if pair.starts_with(['#', ';']) {
                        break;
                    }
                    if let Some((k, v)) = pair.split_once('=')
                        && allowed(k)
                    {
                        host.insert(k.into(), v.into());
                    }
                }
            }
            _ => return Err(invalid()),
        }
    }
    Ok(())
}
pub fn parse(text: &str, is_yaml: bool, source: &Source) -> Result<Vec<Candidate>> {
    let mut groups = BTreeMap::new();
    if is_yaml {
        let root: Value = serde_yaml::from_str(text).map_err(|_| invalid())?;
        for (k, v) in root.as_object().ok_or_else(invalid)? {
            yaml(k, v, &mut groups, 0)?;
        }
    } else {
        ini(text, &mut groups)?;
    }
    let mut parents: HashMap<&str, Vec<&str>> = HashMap::new();
    for (key, g) in &groups {
        for child in &g.children {
            parents.entry(child).or_default().push(key);
        }
    }
    fn lineage<'a>(
        key: &'a str,
        parents: &HashMap<&'a str, Vec<&'a str>>,
        seen: &mut Vec<&'a str>,
        path: &mut Vec<&'a str>,
    ) -> Result<()> {
        if path.contains(&key) || path.len() > 32 {
            return Err(invalid());
        }
        if seen.contains(&key) {
            return Ok(());
        }
        path.push(key);
        for p in parents.get(key).into_iter().flatten() {
            lineage(p, parents, seen, path)?;
        }
        path.pop();
        seen.push(key);
        Ok(())
    }
    let mut hosts: BTreeMap<&str, (Vars, Vars, BTreeSet<String>, String)> = BTreeMap::new();
    for (k, g) in &groups {
        let mut order = vec![];
        lineage(k, &parents, &mut order, &mut vec![])?;
        for (alias, overrides) in &g.hosts {
            let (inherited, local, tags, group) = hosts.entry(alias).or_default();
            if let Some(all) = groups.get("all") {
                inherited.extend(all.vars.clone());
            }
            for ancestor in &order {
                inherited.extend(groups[*ancestor].vars.clone());
                if !matches!(*ancestor, "all" | "ungrouped") {
                    tags.insert(ancestor.to_string());
                }
            }
            local.extend(overrides.clone());
            if !matches!(k.as_str(), "all" | "ungrouped") {
                group.clone_from(k);
            }
        }
    }
    hosts
        .into_iter()
        .map(|(alias, (mut vars, local, tags, group))| {
            vars.extend(local);
            let mut h = host(
                alias.into(),
                alias.into(),
                vars.remove("ansible_host").unwrap_or_else(|| alias.into()),
                source,
            );
            if let Some(user) = vars.remove("ansible_user") {
                h.username = user;
            }
            if let Some(p) = vars.remove("ansible_port") {
                h.port = p.parse().map_err(|_| invalid())?;
            }
            h.tags = tags.into_iter().collect();
            if !group.is_empty() {
                h.group = group;
            }
            Ok(h)
        })
        .collect()
}
