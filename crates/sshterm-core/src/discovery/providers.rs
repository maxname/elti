use super::*;
fn array<'a>(v: &'a Value, key: &str) -> Result<&'a Vec<Value>> {
    v[key].as_array().ok_or_else(invalid)
}
fn ip(v: &Value) -> String {
    v.as_str()
        .filter(|s| s.parse::<std::net::IpAddr>().is_ok())
        .unwrap_or_default()
        .into()
}

pub fn aws(v: &Value, region: &str, source: &Source) -> Result<Vec<Candidate>> {
    let mut out = Vec::new();
    for reservation in array(v, "Reservations")? {
        for vm in array(reservation, "Instances")? {
            let id = string(&vm["InstanceId"]);
            let address = ip(&vm[if source.private_ip {
                "PrivateIpAddress"
            } else {
                "PublicIpAddress"
            }]);
            if address.is_empty() {
                continue;
            }
            let tags: BTreeMap<_, _> = vm["Tags"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|t| (string(&t["Key"]), string(&t["Value"])))
                .collect();
            let mut row = host(
                format!("{region}:{id}"),
                tags.get("Name").cloned().unwrap_or(id),
                address,
                source,
            );
            row.group = tags.get("Group").cloned().unwrap_or_else(|| region.into());
            row.tags = tags
                .into_iter()
                .filter(|(k, _)| k != "Name")
                .map(|(k, v)| format!("{k}={v}"))
                .collect();
            out.push(row);
        }
    }
    Ok(out)
}
pub fn hetzner(v: &Value, s: &Source) -> Result<Vec<Candidate>> {
    let mut out = Vec::new();
    for vm in array(v, "servers")? {
        let address = if s.private_ip {
            ip(&vm["private_net"][0]["ip"])
        } else {
            ip(&vm["public_net"]["ipv4"]["ip"])
        };
        if address.is_empty() {
            continue;
        }
        let mut h = host(string(&vm["id"]), string(&vm["name"]), address, s);
        h.tags = vm["labels"]
            .as_object()
            .into_iter()
            .flatten()
            .map(|(k, v)| format!("{k}={}", string(v)))
            .collect();
        out.push(h);
    }
    Ok(out)
}
pub fn digital_ocean(v: &Value, s: &Source) -> Result<Vec<Candidate>> {
    let mut out = Vec::new();
    for vm in array(v, "droplets")? {
        let network = if s.private_ip { "private" } else { "public" };
        let Some(address) = ["v4", "v6"]
            .into_iter()
            .flat_map(|family| vm["networks"][family].as_array().into_iter().flatten())
            .find(|net| net["type"] == network)
            .map(|net| ip(&net["ip_address"]))
        else {
            continue;
        };
        let mut h = host(string(&vm["id"]), string(&vm["name"]), address, s);
        h.tags = vm["tags"]
            .as_array()
            .into_iter()
            .flatten()
            .map(string)
            .collect();
        out.push(h);
    }
    Ok(out)
}
pub fn tailscale(v: &Value, s: &Source) -> Result<Vec<Candidate>> {
    if v["BackendState"] != "Running" {
        return Err(unavailable());
    }
    let mut out = vec![];
    for peer in v["Peer"]
        .as_object()
        .ok_or_else(invalid)?
        .values()
        .chain(std::iter::once(&v["Self"]))
    {
        let dns = string(&peer["DNSName"]);
        let address = dns.trim_end_matches('.');
        if !address.is_empty() {
            out.push(host(
                string(&peer["ID"]),
                string(&peer["HostName"]),
                address.into(),
                s,
            ));
        }
    }
    Ok(out)
}
pub fn guest_address(v: &Value, container: bool) -> Result<Option<String>> {
    let interfaces = if container {
        v["data"].as_array()
    } else {
        v["data"]["result"].as_array()
    }
    .ok_or_else(invalid)?;
    Ok(interfaces
        .iter()
        .filter(|i| i["name"] != "lo")
        .flat_map(|i| {
            let mut addresses = vec![string(&i["inet"]), string(&i["inet6"])];
            addresses.extend(
                i["ip-addresses"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|ip| string(&ip["ip-address"])),
            );
            addresses
        })
        .filter_map(|a| a.split('/').next()?.parse::<std::net::IpAddr>().ok())
        .find(|a| {
            !a.is_loopback()
                && !a.is_unspecified()
                && !matches!(a,std::net::IpAddr::V6(ip) if ip.is_unicast_link_local())
        })
        .map(|ip| ip.to_string()))
}
