"""Generate and use this publisher's local signing identities on Windows."""
from __future__ import annotations

import argparse
import base64
import contextlib
import hashlib
import json
import os
import re
import subprocess
import tempfile
import zipfile
import secrets
import sys
from pathlib import Path

import ntsecuritycon
import win32api
import win32con
import win32crypt
import win32security
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import Encoding, PrivateFormat, PublicFormat, NoEncryption


PROJECT = Path(__file__).resolve().parents[1]
PUBLIC_KEY = PROJECT / "src-tauri" / "src" / "update-public-key.bin"
VAULT = Path(os.environ["LOCALAPPDATA"]) / "ProfessorChat-ReleaseSigning"
UPDATE_SEED = VAULT / "ui-update-ed25519.dpapi"
ANDROID_PASSWORD = VAULT / "android-release-password.dpapi"
ANDROID_KEYSTORE = VAULT / "android-release.p12"
LINEAGE = VAULT / "android-signing.lineage"
LINEAGE_BACKUP = VAULT / "android-signing-before-permission.lineage"
OLD_CERT = "e08e8ae54c8ac1718bbbf2cd82e18fe7ab6362e42a3a0739941a5eda77222863"
ALIAS = "professor-chat-release"
ANDROID_PIN = PROJECT / "scripts" / "android-release-cert.sha256"
MAX_ZIP = 32 * 1024 * 1024
MAX_UNPACKED = 128 * 1024 * 1024
MAX_FILES = 4096
TARGETS = ("windows-x64", "android-arm64-v8a", "android-x86_64")
VERSION = re.compile(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)")
LEGACY_CAPABILITIES = {
    "installed data": True, "shared UID": False, "permission": True,
    "rollback": False, "auth": False,
}


def secure_vault() -> None:
    VAULT.mkdir(exist_ok=True)
    if VAULT.is_symlink() or VAULT.resolve() != VAULT:
        raise RuntimeError("Signing vault cannot be a linked directory")
    token = win32security.OpenProcessToken(win32api.GetCurrentProcess(), win32con.TOKEN_QUERY)
    user_sid = win32security.GetTokenInformation(token, win32security.TokenUser)[0]
    acl = win32security.ACL()
    inherit = win32con.OBJECT_INHERIT_ACE | win32con.CONTAINER_INHERIT_ACE
    for sid in (user_sid, win32security.CreateWellKnownSid(win32security.WinLocalSystemSid, None)):
        acl.AddAccessAllowedAceEx(win32security.ACL_REVISION_DS, inherit, ntsecuritycon.FILE_ALL_ACCESS, sid)
    win32security.SetNamedSecurityInfo(
        str(VAULT), win32security.SE_FILE_OBJECT,
        win32security.DACL_SECURITY_INFORMATION | win32security.PROTECTED_DACL_SECURITY_INFORMATION,
        None, None, acl, None)


@contextlib.contextmanager
def locked_vault():
    import msvcrt
    secure_vault()
    with (VAULT / ".lock").open("a+b") as handle:
        if handle.tell() == 0:
            handle.write(b"\0")
            handle.flush()
        handle.seek(0)
        msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
        try:
            yield
        finally:
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)


def write_new(path: Path, data: bytes) -> None:
    """Atomically create a file without replacing an existing identity."""
    scratch = path.with_name(path.name + ".new-" + secrets.token_hex(8))
    try:
        with scratch.open("xb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.rename(scratch, path)  # Windows refuses an existing target.
    finally:
        scratch.unlink(missing_ok=True)


def protect(data: bytes) -> bytes:
    return win32crypt.CryptProtectData(data, "Professor Chat release key", None, None, None, 1)


def unprotect(path: Path) -> bytes:
    return win32crypt.CryptUnprotectData(path.read_bytes(), None, None, None, 1)[1]


def update_key(initialize: bool = False) -> Ed25519PrivateKey:
    if not UPDATE_SEED.exists():
        if PUBLIC_KEY.exists() or not initialize:
            raise RuntimeError("This publisher lacks the private key for the pinned update identity")
        seed = Ed25519PrivateKey.generate().private_bytes(Encoding.Raw, PrivateFormat.Raw, NoEncryption())
        write_new(UPDATE_SEED, protect(seed))
    key = Ed25519PrivateKey.from_private_bytes(unprotect(UPDATE_SEED))
    public = key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    if not PUBLIC_KEY.exists():
        if not initialize:
            raise RuntimeError("Pinned public key missing")
        write_new(PUBLIC_KEY, public)
    if PUBLIC_KEY.read_bytes() != public:
        raise RuntimeError("Signing key does not match the pinned public key")
    return key


def invoke(command: list[str | Path], env: dict[str, str] | None = None) -> bytes:
    run = subprocess.run([str(arg) for arg in command], env=env, capture_output=True)
    if run.returncode:
        # Passwords are passed via private environment variables, never in argv.
        raise RuntimeError(f"{Path(command[0]).name} failed ({run.returncode}): " +
                           run.stderr.decode("utf-8", errors="replace")[-1400:])
    return run.stdout


def android_env() -> dict[str, str]:
    return dict(os.environ, PC_ANDROID_RELEASE_PASSWORD=unprotect(ANDROID_PASSWORD).decode("ascii"),
                PC_ANDROID_LEGACY_PASSWORD="android")


def certificate_digest(store: Path, alias: str, password_env: str, env: dict[str, str]) -> str:
    der = invoke(["keytool", "-exportcert", "-keystore", store, "-alias", alias,
                  "-storepass:env", password_env], env)
    return hashlib.sha256(der).hexdigest()


def signer_command(signer: Path) -> list[str | Path]:
    jar = signer.parent / "lib" / "apksigner.jar"
    if not jar.is_file():
        raise RuntimeError("Missing Android SDK apksigner JAR")
    return ["java", "-jar", jar]


def old_args(store: Path) -> list[str | Path]:
    return ["--ks", store, "--ks-key-alias", "androiddebugkey",
            "--ks-pass", "env:PC_ANDROID_LEGACY_PASSWORD", "--key-pass", "env:PC_ANDROID_LEGACY_PASSWORD"]


def new_args() -> list[str | Path]:
    return ["--ks", ANDROID_KEYSTORE, "--ks-key-alias", ALIAS,
            "--ks-pass", "env:PC_ANDROID_RELEASE_PASSWORD", "--key-pass", "env:PC_ANDROID_RELEASE_PASSWORD"]


def legacy_capabilities(signer: Path, lineage: Path, release_cert: str) -> dict[str, bool]:
    report = invoke(signer_command(signer) + [
        "lineage", "--in", lineage, "--print-certs", "--verbose",
    ]).decode("utf-8", errors="replace")
    digests = re.findall(r"(?m)^Signer #\d+ in lineage certificate SHA-256 digest: ([0-9a-fA-F]+)", report)
    if [digest.lower() for digest in digests] != [OLD_CERT, release_cert]:
        raise RuntimeError("Android signing lineage does not link the pinned certificates in order")
    first = report.split("Signer #2 in lineage certificate DN:", 1)[0]
    return {name: value == "true" for name, value in
            re.findall(r"(?m)^Has (.+?) capability\s*:\s*(true|false)\s*$", first)}


def require_lineage(signer: Path, lineage: Path, release_cert: str) -> None:
    if legacy_capabilities(signer, lineage, release_cert) != LEGACY_CAPABILITIES:
        raise RuntimeError("Android signing lineage capabilities differ from release policy; run init-android")


def migrate_lineage(old_store: Path, signer: Path, release_cert: str) -> None:
    legacy = legacy_capabilities(signer, LINEAGE, release_cert)
    if legacy == LEGACY_CAPABILITIES:
        return
    if legacy != dict(LEGACY_CAPABILITIES, permission=False):
        raise RuntimeError("Unexpected legacy Android signing lineage capabilities")
    # The package manager requires permission continuity when the same app
    # redeclares its existing AndroidX signature permission after rotation.
    with tempfile.TemporaryDirectory(dir=VAULT, prefix=".rotation-") as scratch:
        revised = Path(scratch) / "rotation.bin"
        invoke(signer_command(signer) + ["lineage", "--in", LINEAGE, "--out", revised,
               "--signer", *old_args(old_store), "--set-permission", "true"], android_env())
        require_lineage(signer, revised, release_cert)
        if not LINEAGE_BACKUP.exists():
            write_new(LINEAGE_BACKUP, LINEAGE.read_bytes())
        os.replace(revised, LINEAGE)


def android_identity(old_store: Path, signer: Path, initialize: bool = False) -> str:
    legacy_env = dict(os.environ, PC_ANDROID_LEGACY_PASSWORD="android")
    old_digest = certificate_digest(old_store, "androiddebugkey", "PC_ANDROID_LEGACY_PASSWORD", legacy_env)
    if old_digest != OLD_CERT:
        raise RuntimeError("Prior candidate certificate does not match the selected legacy keystore")
    if not ANDROID_KEYSTORE.exists() and (ANDROID_PIN.exists() or LINEAGE.exists() or not initialize):
        raise RuntimeError("The publisher's known Android release keystore is missing")
    if not ANDROID_PASSWORD.exists():
        if ANDROID_KEYSTORE.exists() or ANDROID_PIN.exists() or not initialize:
            raise RuntimeError("The publisher's Android keystore password is missing")
        write_new(ANDROID_PASSWORD, protect(secrets.token_urlsafe(48).encode("ascii")))
    env = android_env()
    if not ANDROID_KEYSTORE.exists():
        # Generate on the private volume. Publishing the identity is a separate atomic rename.
        with tempfile.TemporaryDirectory(dir=VAULT, prefix=".keygen-") as scratch:
            temp_store = Path(scratch) / "release.p12"
            invoke(["keytool", "-genkeypair", "-noprompt", "-storetype", "PKCS12", "-keystore", temp_store,
                    "-storepass:env", "PC_ANDROID_RELEASE_PASSWORD", "-keypass:env", "PC_ANDROID_RELEASE_PASSWORD",
                    "-alias", ALIAS, "-keyalg", "RSA", "-keysize", "3072", "-sigalg", "SHA256withRSA",
                    "-validity", "10000", "-dname", "CN=Professor Chat Release,O=Professor Chat"], env)
            os.rename(temp_store, ANDROID_KEYSTORE)
    fingerprint = certificate_digest(ANDROID_KEYSTORE, ALIAS, "PC_ANDROID_RELEASE_PASSWORD", env)
    if not ANDROID_PIN.exists() and initialize:
        write_new(ANDROID_PIN, (fingerprint + "\n").encode("ascii"))
    if not ANDROID_PIN.is_file() or ANDROID_PIN.read_text("ascii").strip() != fingerprint:
        raise RuntimeError("Android release certificate differs from the pinned identity")
    if not LINEAGE.is_file():
        if not initialize:
            raise RuntimeError("Android signing lineage is missing; run init-android once")
        with tempfile.TemporaryDirectory(dir=VAULT, prefix=".rotation-") as scratch:
            temp_lineage = Path(scratch) / "rotation.bin"
            invoke(signer_command(signer) + ["rotate", "--out", temp_lineage, "--old-signer",
                   *old_args(old_store), "--set-installed-data", "true", "--set-shared-uid", "false",
                   "--set-permission", "true", "--set-rollback", "false", "--set-auth", "false",
                   "--new-signer", *new_args()], env)
            os.rename(temp_lineage, LINEAGE)
    if initialize:
        migrate_lineage(old_store, signer, fingerprint)
    else:
        require_lineage(signer, LINEAGE, fingerprint)
    return fingerprint


def sign_apk(signer: Path, old: Path, apk: Path, out: Path) -> None:
    with locked_vault():
        fingerprint = android_identity(old, signer)
        cli = signer_command(signer)
        if out.exists():
            raise RuntimeError("APK output already exists; use a new build directory")
        with tempfile.TemporaryDirectory(dir=out.parent, prefix=".signed-") as scratch:
            temporary = Path(scratch) / "signed.apk"
            invoke(cli + ["sign", *old_args(old), "--next-signer", *new_args(), "--lineage", LINEAGE,
                   "--rotation-min-sdk-version", "28", "--v4-signing-enabled", "false",
                   "--out", temporary, apk], android_env())
            # Verify the actual modern signer and the fallback used by API 24-27.
            for lo, hi, wanted in [(24, 27, OLD_CERT), (28, 32, fingerprint), (33, 37, fingerprint)]:
                report = invoke(cli + ["verify", "--min-sdk-version", str(lo), "--max-sdk-version", str(hi),
                                       "--print-certs", temporary]).decode("utf-8", errors="replace")
                digests = re.findall(r"Signer #\d+ certificate SHA-256 digest: ([0-9a-fA-F]+)", report)
                if not digests or any(d.lower() != wanted for d in digests):
                    raise RuntimeError(f"Android certificate check failed for API {lo}-{hi}: {digests}")
            require_lineage(signer, temporary, fingerprint)
            os.rename(temporary, out)
    print("Android release certificate SHA-256", fingerprint)


def artifact_name(version: str, target: str) -> str:
    suffix = "_windows-x64-setup.exe" if target == "windows-x64" else "_" + target + ".apk"
    return "Professor-Chat_" + version + suffix


def metadata(path: Path) -> dict:
    digest = hashlib.sha256()
    with path.open("rb") as reader:
        for chunk in iter(lambda: reader.read(1 << 20), b""):
            digest.update(chunk)
    return {"name": path.name, "sha256": digest.hexdigest(), "bytes": path.stat().st_size}


def verify_name(name: str) -> None:
    reserved = re.compile(r"(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?", re.I)
    if len(name) > 240 or any(not re.fullmatch(r"[a-zA-Z0-9_+.-]+", part) or
                              part.startswith(".") or part.endswith(".") or reserved.fullmatch(part)
                              for part in name.split("/")):
        raise ValueError("Unsupported or ambiguous UI asset path: " + name)


def ui_files(dist: Path):
    for source in sorted(dist.rglob("*"), key=lambda p: p.relative_to(dist).as_posix()):
        if source.is_symlink() or source.resolve() != source:
            raise ValueError("Linked path in UI build")
        if source.is_dir():
            continue
        if not source.is_file():
            raise ValueError("Non-regular UI resource")
        name = source.relative_to(dist).as_posix()
        verify_name(name)
        yield source, name


def ui_fingerprint(dist: Path) -> str:
    digest = hashlib.sha256()
    for source, name in ui_files(dist.resolve(strict=True)):
        digest.update((name + " " + metadata(source)["sha256"] + "\n").encode("ascii"))
    return digest.hexdigest()


def package_ui(dist: Path, out: Path, fixture_kind: str | None = None) -> None:
    dist = dist.resolve(strict=True)
    index = (dist / "index.html").read_text("utf-8")
    if "</head>" not in index or "professor-chat-update-boot" in index:
        raise RuntimeError("UI distribution must have a UTF-8 entry point that accepts a native boot ticket")
    seen: set[str] = set()
    total = 0
    with zipfile.ZipFile(out, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as writer:
        for source, name in ui_files(dist):
            if name.casefold() in seen:
                raise ValueError("Duplicate UI path " + name)
            seen.add(name.casefold())
            if source.stat().st_size > MAX_ZIP:
                raise ValueError("UI resource exceeds the native entry size limit")
            # Fixed UTC date, Unix regular-file metadata and no directory entries.
            info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            content = source.read_bytes()
            if name == "index.html" and fixture_kind:
                mark = '<meta name="professor-chat-qa-fixture" content="' + fixture_kind + '">'
                if fixture_kind == "healthy":
                    # The real bundled React startup sends the boot acknowledgement.
                    html = index.replace("</head>", mark + "</head>", 1)
                else:
                    html = ('<!doctype html><html><head><meta charset="utf-8">' + mark +
                            '<title>Offline update test</title></head><body><main>'
                            'Offline fixture deliberately awaiting rollback.</main></body></html>')
                content = html.encode("utf-8")
            total += len(content)
            if len(content) > MAX_ZIP or total > MAX_UNPACKED or len(seen) > MAX_FILES:
                raise ValueError("UI archive exceeds the native update envelope")
            writer.writestr(info, content, compresslevel=9)
    if out.stat().st_size > MAX_ZIP:
        raise ValueError("Compressed UI archive exceeds 32 MiB")


def sign_feed(dist: Path, build_manifest: Path, notes: str, native_api: int,
              min_host: str | None = None, qa_version: str | None = None,
              qa_dir: Path | None = None, fixture_kind: str | None = None) -> None:
    build = json.loads(build_manifest.read_text("utf-8-sig"))
    base_version = build["version"]
    version = qa_version or base_version
    min_host = min_host or base_version
    if not all(VERSION.fullmatch(v) for v in (version, min_host, base_version)) or native_api < 1:
        raise ValueError("Invalid release or native API version")
    if tuple(map(int, min_host.split("."))) > tuple(map(int, version.split("."))):
        raise ValueError("Required host version cannot exceed the release version")
    root = build_manifest.parent
    out = qa_dir if qa_version else root
    if out is None:
        raise ValueError("Missing fixture output directory")
    if qa_version:
        if tuple(map(int, qa_version.split("."))) <= tuple(map(int, base_version.split("."))):
            raise ValueError("A QA fixture must be newer than the native host")
        fixture_root = (PROJECT / "output" / "m13-sign" / "fixtures").resolve()
        if fixture_root not in out.resolve().parents or fixture_kind not in ("healthy", "unhealthy"):
            raise ValueError("Keep signed QA fixtures in the private fixture output tree")
    if not notes.strip() or len(notes.encode("utf-8")) > 8192:
        raise ValueError("Release notes must contain 1-8192 UTF-8 bytes")
    if dist.resolve() != (Path(build["sourceWorkspace"]) / "dist").resolve():
        raise ValueError("UI package must use the staged release's dist directory")
    if ui_fingerprint(dist) != build.get("uiSourceSha256"):
        raise ValueError("The staged UI changed after the installers were built")
    if qa_version:
        out.mkdir(parents=True, exist_ok=True)
    final_zip = out / "professor-chat-ui.zip"
    final_json = out / "professor-chat-update.json"
    if final_json.exists() or final_zip.exists():
        raise RuntimeError("Signed output already exists; choose a new output directory")
    installers = {}
    for target in TARGETS:
        rows = [r for r in build["artifacts"] if r["target"] == target]
        if len(rows) != 1 or rows[0]["file"] != artifact_name(base_version, target):
            raise ValueError("Missing or incorrectly named public installer for " + target)
        row = rows[0]
        if target.startswith("android") and row.get("releaseCertificateSha256") != ANDROID_PIN.read_text("ascii").strip():
            raise ValueError("Public manifest requires the Android release identity")
        artifact = metadata(root / row["file"])
        if artifact["sha256"] != row["sha256"].lower() or artifact["bytes"] != row["bytes"]:
            raise ValueError("Installer differs from the build record")
        artifact["name"] = artifact_name(version, target)
        installers[target] = artifact
    with locked_vault():
        signer = update_key()
        with tempfile.TemporaryDirectory(dir=out, prefix=".feed-") as scratch:
            archive = Path(scratch) / final_zip.name
            package_ui(dist, archive, fixture_kind)
            payload = {"schema": 1, "version": version, "minHostVersion": min_host, "nativeApi": native_api,
                       "notes": notes.strip(), "ui": metadata(archive), "installers": installers}
            signed = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8")
            signature = signer.sign(signed)
            signer.public_key().verify(signature, signed)
            envelope = {field: base64.b64encode(raw).decode("ascii") for field, raw in
                        (("signed", signed), ("signature", signature))}
            encoded = (json.dumps(envelope, separators=(",", ":")) + "\n").encode("ascii")
            os.rename(archive, final_zip)
            try:
                write_new(final_json, encoded)
            except BaseException:
                final_zip.unlink(missing_ok=True)
                raise
    print(f"Signed UI {version}: {payload['ui']['bytes']} bytes, SHA-256 {payload['ui']['sha256']}")


def check_build_artifact(root: Path, row: dict) -> Path:
    path = root / row["file"]
    actual = metadata(path)
    if actual["sha256"] != row["sha256"] or actual["bytes"] != row["bytes"]:
        raise ValueError("Build artifact differs from recorded bytes: " + path.name)
    return path


def apk_payload(path: Path) -> dict[str, bytes]:
    # v2/v3 signing blocks sit outside ZIP entries. Ignore only the files
    # that apksigner generates for the older JAR signature scheme.
    signing_file = re.compile(r"META-INF/(?:MANIFEST\.MF|[^/]+\.(?:SF|RSA|DSA|EC)|SIG-[^/]+)", re.I)
    entries = {}
    with zipfile.ZipFile(path) as archive:
        for entry in archive.infolist():
            if entry.is_dir() or signing_file.fullmatch(entry.filename):
                continue
            if entry.filename in entries:
                raise ValueError("Duplicate ZIP entry in " + path.name)
            with archive.open(entry) as source:
                digest = hashlib.sha256()
                for chunk in iter(lambda: source.read(1 << 20), b""):
                    digest.update(chunk)
            entries[entry.filename] = digest.digest()
    return entries


def verify_apk_format(signer: Path, path: Path, version: str, abi: str) -> None:
    invoke([signer.parent / "zipalign.exe", "-c", "-P", "16", "4", path])
    badging = invoke([signer.parent / "aapt.exe", "dump", "badging", path]).decode("utf-8", errors="replace")
    if ("package: name='app.professorchat.client'" not in badging or
            f"versionName='{version}'" not in badging or
            not re.search(r"(?m)^native-code:\s+'" + re.escape(abi) + r"'\s*$", badging)):
        raise ValueError("Unexpected Android package identity, version or ABI in " + path.name)


def resign_release(old_build: Path, output: Path, old_store: Path, signer: Path) -> None:
    old_build = old_build.resolve(strict=True)
    root = old_build.parent
    output = output.resolve()
    if output.parent != root.parent or output.exists():
        raise ValueError("Choose a new sibling for the corrected release")
    build = json.loads(old_build.read_text("utf-8-sig"))
    version = build["version"]
    if (build.get("state") != "built" or build.get("tag") != "v" + version or
            not VERSION.fullmatch(version) or build.get("sourceManifest") != "sources.json"):
        raise ValueError("Re-signing requires a completed public build")
    source = root / build["sourceManifest"]
    if metadata(source)["sha256"] != build["sourceSha256"]:
        raise ValueError("Original source manifest differs from the build record")
    if sorted(row["file"] for row in build["hotUpdate"]) != ["professor-chat-ui.zip", "professor-chat-update.json"]:
        raise ValueError("Original build has unexpected hot update assets")
    for row in build["hotUpdate"]:
        check_build_artifact(root, row)

    envelope = json.loads((root / "professor-chat-update.json").read_text("ascii"))
    payload = base64.b64decode(envelope["signed"], validate=True)
    Ed25519PublicKey.from_public_bytes(PUBLIC_KEY.read_bytes()).verify(
        base64.b64decode(envelope["signature"], validate=True), payload)
    signed = json.loads(payload)
    if signed["version"] != version or signed["ui"] != metadata(root / "professor-chat-ui.zip"):
        raise ValueError("Original signed update differs from the completed build")
    workspace = Path(build["sourceWorkspace"])
    if ui_fingerprint(workspace / "dist") != build["uiSourceSha256"]:
        raise ValueError("Staged UI differs from the completed build")
    if sorted(row["target"] for row in build["artifacts"]) != sorted(TARGETS):
        raise ValueError("A public build must contain exactly three installers")

    with tempfile.TemporaryDirectory(dir=output.parent, prefix=".resign-") as scratch:
        staged = Path(scratch) / "release"
        staged.mkdir()
        (staged / source.name).write_bytes(source.read_bytes())
        for row in build["artifacts"]:
            target = row["target"]
            if row["file"] != artifact_name(version, target):
                raise ValueError("Unexpected installer file name")
            original = check_build_artifact(root, row)
            if signed["installers"][target] != metadata(original):
                raise ValueError("Original installer differs from the signed release")
            refreshed = staged / original.name
            if target == "windows-x64":
                refreshed.write_bytes(original.read_bytes())
                continue
            abi = target.removeprefix("android-")
            aligned = workspace / f"aligned-{abi}.apk"
            before = apk_payload(aligned)
            if before != apk_payload(original):
                raise ValueError("Aligned APK content differs from the frozen build")
            sign_apk(signer, old_store, aligned, refreshed)
            verify_apk_format(signer, refreshed, version, abi)
            if before != apk_payload(refreshed):
                raise ValueError("Signing changed Android package payload")
            real = metadata(refreshed)
            row.update(bytes=real["bytes"], sha256=real["sha256"],
                       unsignedAlignedSha256=metadata(aligned)["sha256"], legacyPermissionCapability=True)
        build.pop("hotUpdate")
        build["reSignedFrom"] = root.name
        candidate = staged / "manifest.json"
        candidate.write_text(json.dumps(build, indent=2) + "\n", encoding="utf-8")
        sign_feed(workspace / "dist", candidate, signed["notes"], signed["nativeApi"], signed["minHostVersion"])
        if metadata(staged / "professor-chat-ui.zip") != signed["ui"]:
            raise ValueError("Re-signing changed the published UI archive")
        build["hotUpdate"] = []
        for name in ("professor-chat-ui.zip", "professor-chat-update.json"):
            asset = metadata(staged / name)
            build["hotUpdate"].append({"file": name, "bytes": asset["bytes"], "sha256": asset["sha256"]})
        candidate.write_text(json.dumps(build, indent=2) + "\n", encoding="utf-8")
        os.rename(staged, output)
    print(output / candidate.name)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("init-update")
    fingerprint = commands.add_parser("fingerprint")
    fingerprint.add_argument("--dist", required=True, type=Path)
    initialize = commands.add_parser("init-android")
    sign = commands.add_parser("sign-apk")
    resign = commands.add_parser("resign-release")
    resign.add_argument("--build-manifest", required=True, type=Path)
    resign.add_argument("--output", required=True, type=Path)
    for sub in (initialize, sign, resign):
        sub.add_argument("--apksigner", required=True, type=Path)
        sub.add_argument("--old-keystore", required=True, type=Path)
    sign.add_argument("--input", type=Path, required=True)
    sign.add_argument("--output", type=Path, required=True)
    feed = commands.add_parser("sign-feed")
    feed.add_argument("--dist", required=True, type=Path)
    feed.add_argument("--build-manifest", required=True, type=Path)
    feed.add_argument("--notes-file", required=True, type=Path)
    feed.add_argument("--native-api", default=1, type=int)
    feed.add_argument("--min-host-version")
    fixture = commands.add_parser("fixtures")
    fixture.add_argument("--build-manifest", required=True, type=Path)
    fixture.add_argument("--version", required=True)
    fixture.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    if args.command == "init-update":
        with locked_vault():
            update_key(initialize=True)
        print("Update public key SHA-256", hashlib.sha256(PUBLIC_KEY.read_bytes()).hexdigest())
    elif args.command == "fingerprint":
        print(ui_fingerprint(args.dist))
    elif args.command == "init-android":
        with locked_vault():
            fp = android_identity(args.old_keystore, args.apksigner, initialize=True)
        print("Android release certificate SHA-256", fp)
    elif args.command == "sign-apk":
        sign_apk(args.apksigner, args.old_keystore, args.input, args.output)
    elif args.command == "resign-release":
        resign_release(args.build_manifest, args.output, args.old_keystore, args.apksigner)
    elif args.command == "fixtures":
        release = json.loads(args.build_manifest.read_text("utf-8-sig"))
        if release.get("state") != "built":
            raise ValueError("Validate the complete public candidate before creating fixtures")
        dist = Path(release["sourceWorkspace"]) / "dist"
        for kind in ("healthy", "unhealthy"):
            sign_feed(dist, args.build_manifest, "Private offline UI verification: " + kind, 1,
                      release["version"], args.version, args.output / kind, kind)
    else:
        sign_feed(args.dist, args.build_manifest, args.notes_file.read_text("utf-8-sig"),
                  args.native_api, args.min_host_version)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"Signing failed: {error}", file=sys.stderr)
        sys.exit(1)
