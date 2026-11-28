//! Same-origin, signed UI bundles. The archive is never extracted to the filesystem.
use crate::updates::{Updates, invalid};
use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet},
    io::{Cursor, Read},
    sync::Arc,
};
use tauri::{
    Assets, Runtime,
    utils::assets::{AssetKey, AssetsIter, CspHash},
};
use zip::{CompressionMethod, ZipArchive};

pub(crate) const MAX_ZIP: usize = 32 * 1024 * 1024;
const MAX_EXPANDED: u64 = 128 * 1024 * 1024;
const MAX_ENTRY: u64 = 32 * 1024 * 1024;
const MAX_FILES: usize = 4096;
pub(crate) type FileMap = BTreeMap<String, Vec<u8>>;

fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 240
        && name.split('/').all(|part| {
            let base = part
                .split('.')
                .next()
                .unwrap_or_default()
                .to_ascii_uppercase();
            !part.is_empty()
                && !part.starts_with('.')
                && !part.ends_with('.')
                && !matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                && !((base.starts_with("COM") || base.starts_with("LPT"))
                    && base.len() == 4
                    && matches!(base.as_bytes()[3], b'1'..=b'9'))
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.+".contains(&c))
        })
}

fn u16le(data: &[u8], offset: usize) -> Option<usize> {
    Some(u16::from_le_bytes(data.get(offset..offset + 2)?.try_into().ok()?) as usize)
}
fn u32le(data: &[u8], offset: usize) -> Option<usize> {
    Some(u32::from_le_bytes(data.get(offset..offset + 4)?.try_into().ok()?) as usize)
}

// ZIP readers commonly de-duplicate entries by name before exposing them. Check
// the signed central directory and local names before handing entries to zip.
fn check_directory(data: &[u8]) -> Option<usize> {
    let end = data.len().checked_sub(22)?;
    if data.get(end..end + 4)? != b"PK\x05\x06"
        || u32le(data, end + 4)? != 0
        || u16le(data, end + 20)? != 0
    {
        return None;
    }
    let count = u16le(data, end + 10)?;
    let mut at = u32le(data, end + 16)?;
    if !(1..=MAX_FILES).contains(&count)
        || count != u16le(data, end + 8)?
        || at.checked_add(u32le(data, end + 12)?)? != end
    {
        return None;
    }
    let central_start = at;
    let mut names = BTreeSet::new();
    for _ in 0..count {
        if data.get(at..at.checked_add(4)?)? != b"PK\x01\x02" || u16le(data, at + 34)? != 0 {
            return None;
        }
        let name_len = u16le(data, at + 28)?;
        let start = at.checked_add(46)?;
        let stop = start.checked_add(name_len)?;
        let name = data.get(start..stop)?;
        let text = std::str::from_utf8(name).ok()?;
        if !safe_name(text) || !names.insert(text.to_ascii_lowercase()) {
            return None;
        }
        let local = u32le(data, at + 42)?;
        if local >= central_start
            || data.get(local..local.checked_add(4)?)? != b"PK\x03\x04"
            || u16le(data, local + 26)? != name_len
        {
            return None;
        }
        let local_name = local.checked_add(30)?;
        if data.get(local_name..local_name.checked_add(name_len)?)? != name {
            return None;
        }
        at = stop
            .checked_add(u16le(data, at + 30)?)?
            .checked_add(u16le(data, at + 32)?)?;
        if at > end {
            return None;
        }
    }
    if at != end
        || !names.contains("index.html")
        || names.iter().any(|name| {
            name.match_indices('/')
                .any(|(i, _)| names.contains(&name[..i]))
        })
    {
        return None;
    }
    Some(count)
}

pub(crate) fn unpack(bytes: &[u8]) -> Result<FileMap, String> {
    if bytes.len() > MAX_ZIP {
        return Err(invalid("UI archive exceeds the download limit"));
    }
    let count =
        check_directory(bytes).ok_or_else(|| invalid("Invalid, duplicate or unsafe ZIP entry"))?;
    let mut archive =
        ZipArchive::new(Cursor::new(bytes)).map_err(|_| invalid("Invalid ZIP archive"))?;
    if archive.len() != count
        || archive
            .has_overlapping_files()
            .map_err(|_| invalid("Invalid ZIP offsets"))?
    {
        return Err(invalid("Inconsistent ZIP entries"));
    }
    let mut total = 0u64;
    let mut assets = BTreeMap::new();
    for i in 0..count {
        let entry = archive
            .by_index(i)
            .map_err(|_| invalid("Unreadable ZIP entry"))?;
        let mode = entry.unix_mode().unwrap_or(0) & 0o170000;
        if !entry.is_file()
            || entry.encrypted()
            || !matches!(mode, 0 | 0o100000)
            || !matches!(
                entry.compression(),
                CompressionMethod::Stored | CompressionMethod::Deflated
            )
        {
            return Err(invalid("Unsupported ZIP entry type"));
        }
        let size = entry.size();
        total = total
            .checked_add(size)
            .ok_or_else(|| invalid("Invalid expanded size"))?;
        if size > MAX_ENTRY || total > MAX_EXPANDED {
            return Err(invalid("UI exceeds the expanded size limit"));
        }
        let name = entry.name().to_owned();
        let mut buf = Vec::with_capacity(size as usize);
        entry
            .take(size + 1)
            .read_to_end(&mut buf)
            .map_err(|_| invalid("Invalid compressed data or checksum"))?;
        if buf.len() as u64 != size {
            return Err(invalid("Incorrect expanded file size"));
        }
        assets.insert(name, buf);
    }
    let index = assets
        .get("index.html")
        .and_then(|b| std::str::from_utf8(b).ok())
        .ok_or_else(|| invalid("Missing UTF-8 index.html"))?;
    if !index.contains("</head>") || index.contains("professor-chat-update-boot") {
        return Err(invalid("Invalid UI entry point"));
    }
    Ok(assets)
}

pub(crate) struct Bundle {
    pub files: FileMap,
    pub version: String,
    pub boot_id: String,
}
impl Bundle {
    pub fn new(version: String, mut files: FileMap) -> Self {
        let boot_id = uuid::Uuid::new_v4().to_string();
        let index = files.get_mut("index.html").expect("validated entry point");
        let html = std::str::from_utf8(index).expect("validated UTF-8");
        *index = html
            .replacen(
                "</head>",
                &format!(r#"<meta name="professor-chat-update-boot" content="{boot_id}"></head>"#),
                1,
            )
            .into_bytes();
        Self {
            version,
            files,
            boot_id,
        }
    }
}

struct SignedAssets<R: Runtime> {
    embedded: Box<dyn Assets<R>>,
    updates: Arc<Updates>,
}
pub(crate) fn wrap<R: Runtime>(context: &mut tauri::Context<R>, updates: Arc<Updates>) {
    // set_assets necessarily takes a new provider before returning the embedded one.
    struct Empty;
    impl<R: Runtime> Assets<R> for Empty {
        fn get(&self, _: &AssetKey) -> Option<Cow<'_, [u8]>> {
            None
        }
        fn iter(&self) -> Box<AssetsIter<'_>> {
            Box::new(std::iter::empty())
        }
        fn csp_hashes(&self, _: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
            Box::new(std::iter::empty())
        }
    }
    let embedded = context.set_assets(Box::new(Empty));
    context.set_assets(Box::new(SignedAssets { embedded, updates }));
}
impl<R: Runtime> Assets<R> for SignedAssets<R> {
    fn setup(&self, app: &tauri::App<R>) {
        self.embedded.setup(app);
    }
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        match self.updates.bundle() {
            Some(bundle) => bundle
                .files
                .get(key.as_ref().strip_prefix('/')?)
                .cloned()
                .map(Cow::Owned),
            None => self.embedded.get(key),
        }
    }
    fn iter(&self) -> Box<AssetsIter<'_>> {
        if let Some(bundle) = self.updates.bundle() {
            let names: Vec<_> = bundle.files.keys().cloned().collect();
            return Box::new(names.into_iter().map(move |k| {
                (
                    Cow::Owned(format!("/{k}")),
                    Cow::Owned(bundle.files[&k].clone()),
                )
            }));
        }
        self.embedded.iter()
    }
    fn csp_hashes(&self, key: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        self.embedded.csp_hashes(key)
    }
}
