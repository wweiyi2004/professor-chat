use super::*;
use ring::{
    rand::SystemRandom,
    signature::{Ed25519KeyPair, KeyPair},
};
use serde_json::json;
use std::{
    fs,
    io::{Cursor, Write},
};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

struct Scratch(PathBuf);
impl Scratch {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!("professor-update-test-{}", uuid::Uuid::new_v4())))
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn keypair() -> Ed25519KeyPair {
    let bytes = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
    Ed25519KeyPair::from_pkcs8(bytes.as_ref()).unwrap()
}
fn pack(files: &[(&str, &str)]) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, body) in files {
        writer
            .start_file(
                *name,
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
            )
            .unwrap();
        writer.write_all(body.as_bytes()).unwrap();
    }
    writer.finish().unwrap().into_inner()
}
fn archive(marker: &str) -> Vec<u8> {
    pack(&[
        (
            "index.html",
            "<!doctype html><html><head><script defer src=\"static/main.js\"></script></head><body></body></html>",
        ),
        ("static/main.js", marker),
        ("static/pdf/worker.mjs", "self.postMessage('verified')"),
        ("LICENSE", "test"),
    ])
}
fn payload(version: &str, zip: &[u8]) -> serde_json::Value {
    let digest = format!("{:x}", Sha256::digest(zip));
    let asset = |name: &str| json!({"name":name,"sha256":digest,"bytes":zip.len()});
    json!({"schema":1,"version":version,"minHostVersion":"1.0.0","nativeApi":1,"notes":"中文说明",
        "ui":asset("professor-chat-ui.zip"),"installers":{
            "windows-x64":asset("Windows.exe"),"android-arm64-v8a":asset("arm64.apk"),"android-x86_64":asset("x86_64.apk")}})
}
fn sign(key: &Ed25519KeyPair, p: &serde_json::Value) -> Vec<u8> {
    let bytes = serde_json::to_vec(p).unwrap();
    serde_json::to_vec(&json!({"signed":STANDARD.encode(&bytes),"signature":STANDARD.encode(key.sign(&bytes).as_ref())})).unwrap()
}
fn put(cache: &Cache, key: &Ed25519KeyPair, version: &str) -> Arc<Bundle> {
    let bytes = archive(version);
    let env = sign(key, &payload(version, &bytes));
    let asset = verified_bundle(&env, &bytes, version, key.public_key().as_ref(), "1.0.0").unwrap();
    cache.install(version, &env, &bytes, "1.0.0").unwrap();
    asset
}
fn healthy(cache: &Cache) {
    open_db(&cache.dir)
        .unwrap()
        .execute("UPDATE activation SET pending=0 WHERE id=1", [])
        .unwrap();
}
#[test]
fn verifies_raw_bytes_exact_sizes_versions_and_platform_names() {
    let key = keypair();
    let other = keypair();
    let bytes = archive("OK");
    let p = payload("1.0.3", &bytes);
    let env = sign(&key, &p);
    let public = key.public_key().as_ref();
    assert!(verify(&env, other.public_key().as_ref()).is_err());
    assert!(verified_bundle(&env, &bytes, "1.0.3", public, "1.0.0").is_ok());
    assert!(verified_bundle(&env, &bytes, "1.0.3", public, "1.0.3").is_err());
    assert!(verified_bundle(&env, &bytes, "1.0.4", public, "1.0.0").is_err());
    let mut changed = bytes.clone();
    changed[0] ^= 1;
    assert!(verified_bundle(&env, &changed, "1.0.3", public, "1.0.0").is_err());
    assert!(verified_bundle(&env, &bytes[1..], "1.0.3", public, "1.0.0").is_err());
    for value in [
        "1.0",
        "1.02.0",
        "1.1.1-beta",
        "-1.0.0",
        "v1.0.0",
        "1.0.0/../",
    ] {
        let mut invalid = p.clone();
        invalid["version"] = json!(value);
        assert!(verify(&sign(&key, &invalid), public).is_err());
    }
    let mut upload = p.clone();
    upload["installers"]["windows-x64"]["name"] = json!("bad/Windows.exe");
    assert!(verify(&sign(&key, &upload), public).is_err());
    let mut incompatible = p;
    incompatible["nativeApi"] = json!(2);
    assert!(
        !compatible(
            &verify(&sign(&key, &incompatible), public).unwrap(),
            "1.0.1"
        )
        .unwrap()
    );
    incompatible["nativeApi"] = json!(1);
    incompatible["minHostVersion"] = json!("1.0.2");
    assert!(
        !compatible(
            &verify(&sign(&key, &incompatible), public).unwrap(),
            "1.0.1"
        )
        .unwrap()
    );
}

#[test]
fn checks_zip_paths_raw_duplicates_sizes_and_symlinks() {
    let index = "<html><head></head></html>";
    for name in [
        "../other.js",
        "static/../other.js",
        "static/x:/bad",
        "static/aux.js",
        "/absolute",
        "foo\\bar.js",
        "static/js/%2e.js",
        "static/./index",
        "hello.",
    ] {
        assert!(
            unpack(&pack(&[("index.html", index), (name, "x")])).is_err(),
            "{name}"
        );
    }
    assert!(unpack(&pack(&[("index.html", index), ("a", "x"), ("A/b", "x")])).is_err());
    assert!(
        unpack(&pack(&[
            ("index.html", index),
            ("foo.js", "x"),
            ("FOO.js", "x")
        ]))
        .is_err()
    );
    let mut dup = pack(&[("index.html", index), ("foo.js", "a"), ("bar.js", "b")]);
    for i in 0..dup.len() - 6 {
        if &dup[i..i + 6] == b"bar.js" {
            dup[i..i + 6].copy_from_slice(b"foo.js");
        }
    }
    assert!(unpack(&dup).is_err());
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    writer
        .start_file("index.html", SimpleFileOptions::default())
        .unwrap();
    writer.write_all(index.as_bytes()).unwrap();
    writer
        .add_symlink("file.js", "link-target", SimpleFileOptions::default())
        .unwrap();
    assert!(unpack(&writer.finish().unwrap().into_inner()).is_err());
    let mut bad = archive("code");
    let end = bad.len() - 22;
    let cd = u32::from_le_bytes(bad[end + 16..end + 20].try_into().unwrap()) as usize;
    bad[cd + 24..cd + 28].copy_from_slice(&(64u32 * 1024 * 1024).to_le_bytes());
    assert!(unpack(&bad).is_err());
    assert!(unpack(&pack(&[("other.html", index)])).is_err());
}

#[test]
fn offline_start_and_automatic_or_explicit_rollback_preserve_high_water() {
    let root = Scratch::new();
    let key = keypair();
    let public = key.public_key().as_ref();
    let api = "1.0.0";
    {
        let cache = Cache::new(root.0.clone()).unwrap();
        assert!(cache.load(public, api).unwrap().is_none());
        let first = put(&cache, &key, "1.0.1");
        assert_eq!(first.files["static/main.js"], b"1.0.1");
        assert!(String::from_utf8_lossy(&first.files["index.html"]).contains(&first.boot_id));
        healthy(&cache);
        put(&cache, &key, "1.0.2");
        // Leave a pending activation to model a crash before React becomes ready.
    }
    let cache = Cache::new(root.0.clone()).unwrap();
    let recovered = cache.load(public, api).unwrap().unwrap();
    assert_eq!(recovered.version, "1.0.1");
    healthy(&cache);
    let p = pointers(&open_db(&root.0).unwrap()).unwrap();
    assert!(!newer("1.0.2", &p, api).unwrap());
    assert!(cache.rollback(public, api).unwrap().is_none());
    assert!(newer("1.0.3", &p, api).unwrap());
}

#[test]
fn offline_integrity_and_secondary_process_leave_bundled_ui_available() {
    let root = Scratch::new();
    let key = keypair();
    let public = key.public_key().as_ref();
    {
        let writer = Cache::new(root.0.clone()).unwrap();
        put(&writer, &key, "1.0.1");
        let secondary = Cache::new(root.0.clone()).unwrap();
        assert!(secondary.writable().is_err());
        assert!(secondary.load(public, "1.0.0").unwrap().is_none());
        healthy(&writer);
        assert_eq!(
            secondary.load(public, "1.0.0").unwrap().unwrap().version,
            "1.0.1"
        );
        open_db(&root.0)
            .unwrap()
            .execute(
                "UPDATE bundles SET archive=zeroblob(length(archive)) WHERE version='1.0.1'",
                [],
            )
            .unwrap();
    }
    let restarted = Cache::new(root.0.clone()).unwrap();
    assert!(restarted.load(public, "1.0.0").unwrap().is_none());
}
