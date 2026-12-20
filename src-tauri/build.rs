use std::path::{Path, PathBuf};
use std::{env, fs};

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            continue;
        }
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else if file_type.is_file() {
            fs::copy(&src_path, &dst_path)?;
        }
    }
    Ok(())
}

fn emit_rerun_if_changed(path: &Path) {
    println!("cargo:rerun-if-changed={}", path.display());
    if path.is_dir()
        && let Ok(entries) = fs::read_dir(path)
    {
        for entry in entries.flatten() {
            emit_rerun_if_changed(&entry.path());
        }
    }
}

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let plugins_src = manifest_dir.join("..").join("plugins");
    let bundled_dst = manifest_dir.join("resources").join("bundled_plugins");
    emit_rerun_if_changed(&plugins_src);

    if plugins_src.is_dir() {
        let _ = fs::remove_dir_all(&bundled_dst);
        if let Err(error) = fs::create_dir_all(&bundled_dst) {
            panic!("failed to create bundled plugins dir: {error}");
        }
        let entries = fs::read_dir(&plugins_src).expect("read plugins dir");
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => continue,
            };
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if !file_type.is_dir() {
                continue;
            }
            let name = entry.file_name();
            if name == "mock" {
                continue;
            }
            let src_path = entry.path();
            emit_rerun_if_changed(&src_path);
            let dst_path = bundled_dst.join(&name);
            if let Err(error) = copy_dir_recursive(&src_path, &dst_path) {
                panic!("failed to copy plugin {}: {}", src_path.display(), error);
            }
        }
    }

    tauri_build::build()
}
