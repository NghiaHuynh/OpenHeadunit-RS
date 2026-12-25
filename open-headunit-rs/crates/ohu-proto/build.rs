fn main() -> Result<(), Box<dyn std::error::Error>> {
    println!("cargo:rerun-if-changed=../../proto/aap_control.proto");
    prost_build::Config::new()
        .compile_protos(&["../../proto/aap_control.proto"], &["../../proto"])?;
    Ok(())
}
