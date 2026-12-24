use serde_json::json;
use std::{
    env, fs,
    io::Write,
    process::{Command, Stdio},
    thread,
    time::Duration,
};
fn read(path: &str) -> String {
    fs::read_to_string(path).unwrap_or_default()
}
fn number(s: Option<&str>) -> u64 {
    s.and_then(|x| x.parse().ok()).unwrap_or(0)
}
fn cpu() -> (u64, u64) {
    let text = read("/proc/stat");
    let parts: Vec<u64> = text
        .lines()
        .next()
        .unwrap_or("")
        .split_whitespace()
        .skip(1)
        .take(8)
        .map(|x| number(Some(x)))
        .collect();
    (
        parts.iter().sum(),
        parts.get(3).copied().unwrap_or(0) + parts.get(4).copied().unwrap_or(0),
    )
}
fn usage(total: u64, free: u64) -> f64 {
    if total == 0 {
        return 0.0;
    }
    100.0 * (total.saturating_sub(free)) as f64 / total as f64
}
fn output(cmd: &str, args: &[&str]) -> String {
    Command::new(cmd)
        .args(args)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default()
}
fn main() {
    let url = env::var("HOMEBASE_URL").expect("Set HOMEBASE_URL");
    let token = env::var("AGENT_TOKEN").expect("Set AGENT_TOKEN");
    assert!(url.starts_with("https://") || url == "http://127.0.0.1:8788/ingest");
    assert!(
        token.len() >= 32
            && token
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    );
    let mut prev = cpu();
    loop {
        thread::sleep(Duration::from_secs(5));
        let cur = cpu();
        let cpu = usage(cur.0.saturating_sub(prev.0), cur.1.saturating_sub(prev.1));
        prev = cur;
        let mem = read("/proc/meminfo");
        let field = |key: &str| {
            number(
                mem.lines()
                    .find(|l| l.starts_with(key))
                    .and_then(|l| l.split_whitespace().nth(1)),
            )
        };
        let disk = output("df", &["-P", "/"]);
        let Some(disk) = disk
            .lines()
            .last()
            .and_then(|l| l.split_whitespace().nth(4))
            .and_then(|x| x.trim_end_matches('%').parse::<u64>().ok())
        else {
            eprintln!("No disk reading");
            continue;
        };
        let network: u64 = read("/proc/net/dev")
            .lines()
            .skip(2)
            .filter(|l| !l.contains("lo:"))
            .map(|l| {
                let mut it = l.split_whitespace();
                number(it.nth(1)) + number(it.nth(7))
            })
            .sum();
        let temp = read("/sys/class/thermal/thermal_zone0/temp")
            .trim()
            .parse::<f64>()
            .ok()
            .map(|v| v / 1000.0);
        let containers = if env::var("DOCKER_STATS").as_deref() == Ok("1") {
            output("docker", &["ps", "-a", "--format", "{{.Names}} {{.State}}"])
        } else {
            String::new()
        };
        let payload = json!({"cpu":cpu,"memory":usage(field("MemTotal:"),field("MemAvailable:")),"disk":disk,"bytes":network,"temp":temp,"uptime":read("/proc/uptime").split_whitespace().next().and_then(|x|x.parse::<f64>().ok()).unwrap_or_default(),"containers":containers.lines().take(64).collect::<Vec<_>>()});
        let mut child = Command::new("curl")
            .args([
                "-q",
                "--silent",
                "--fail",
                "--max-time",
                "4",
                "--header",
                "@-",
                "--header",
                "Content-Type: application/json",
                "--data-binary",
                &payload.to_string(),
                "--url",
                &url,
            ])
            .env_remove("AGENT_TOKEN")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .expect("Install curl");
        if let Some(mut input) = child.stdin.take() {
            let _ = writeln!(input, "Authorization: Bearer {token}");
        }
        if !child.wait().is_ok_and(|s| s.success()) {
            eprintln!("Report failed")
        }
    }
}
#[test]
fn bounded() {
    assert_eq!(usage(100, 25), 75.0);
    assert_eq!(usage(0, 0), 0.0);
    assert_eq!(usage(10, 20), 0.0);
}
