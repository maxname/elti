use std::path::Path;

fn main() {
    // Elti's account and paid service (Settings › Account, its sign-in, the
    // customer portal, the license refresh and Team) are built only when asked for,
    // with ELTI_ACCOUNT=1, until the service is live. Release builds leave it
    // unset. `src/lib/features.ts` reads the same variable for the interface.
    println!("cargo:rerun-if-env-changed=ELTI_ACCOUNT");
    println!("cargo:rustc-check-cfg=cfg(elti_account)");
    if std::env::var("ELTI_ACCOUNT").as_deref() == Ok("1") {
        println!("cargo:rustc-cfg=elti_account");
    }

    // The app ships the `elti` command line as a sidecar (`bundle.externalBin`
    // in tauri.conf.json), and tauri-build wants the binary in place even for
    // `cargo check`. `tauri dev` and `tauri build` put it there themselves;
    // anything else has to be told how. Phones have no `elti` command line
    // (tauri.ios.conf.json and tauri.android.conf.json leave it out).
    let target = std::env::var("TARGET").unwrap_or_default();
    if target.contains("android") || target.contains("apple-ios") {
        tauri_build::build();
        return;
    }
    let extension = if target.contains("windows") {
        ".exe"
    } else {
        ""
    };
    let sidecar = format!("binaries/elti-{target}{extension}");
    println!("cargo:rerun-if-changed={sidecar}");
    if !Path::new(&sidecar).exists() {
        panic!(
            "src-tauri/{sidecar} is missing: run `pnpm sidecar` in the repository root once \
             (it builds crates/elti-cli and copies the binary there), then build again"
        );
    }

    tauri_build::build()
}
