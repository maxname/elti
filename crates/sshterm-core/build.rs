fn main() {
    println!("cargo:rerun-if-changed=src/enclave.m");
    if std::env::var("CARGO_CFG_TARGET_VENDOR").as_deref() == Ok("apple") {
        cc::Build::new()
            .file("src/enclave.m")
            .flag("-fobjc-arc")
            .compile("elti_enclave");
        println!("cargo:rustc-link-lib=framework=Foundation");
        println!("cargo:rustc-link-lib=framework=Security");
    }
}
