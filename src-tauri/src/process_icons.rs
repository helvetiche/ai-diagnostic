use std::collections::HashMap;
use std::ffi::c_void;
use std::mem::size_of;
use std::path::Path;
use std::sync::{Mutex, MutexGuard, OnceLock};

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use windows::core::PCWSTR;
use windows::Win32::Graphics::Gdi::{
    DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER,
    BI_RGB, DIB_RGB_COLORS, HGDIOBJ, RGBQUAD,
};
use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL;
use windows::Win32::UI::Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON};
use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, HICON, ICONINFO};

static ICON_CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();

fn icon_cache() -> MutexGuard<'static, HashMap<String, Option<String>>> {
    ICON_CACHE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn encode_png(width: u32, height: u32, rgba: &[u8]) -> Option<Vec<u8>> {
    let mut output = Vec::new();

    {
        let mut encoder = png::Encoder::new(&mut output, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(rgba).ok()?;
    }

    Some(output)
}

fn icon_to_png(icon: HICON) -> Option<Vec<u8>> {
    let mut icon_info = ICONINFO::default();
    unsafe { GetIconInfo(icon, &mut icon_info) }.ok()?;

    let result = (|| {
        if icon_info.hbmColor.is_invalid() {
            return None;
        }

        let mut bitmap = BITMAP::default();
        let copied = unsafe {
            GetObjectW(
                HGDIOBJ(icon_info.hbmColor.0),
                size_of::<BITMAP>() as i32,
                Some(&mut bitmap as *mut BITMAP as *mut c_void),
            )
        };
        if copied == 0 || bitmap.bmWidth <= 0 || bitmap.bmHeight <= 0 {
            return None;
        }
        if bitmap.bmWidth > 512 || bitmap.bmHeight > 512 {
            return None;
        }

        let width = bitmap.bmWidth as u32;
        let height = bitmap.bmHeight as u32;
        let pixel_len = (width * height * 4) as usize;
        let mut color = vec![0u8; pixel_len];
        let mut mask = vec![0u8; pixel_len];

        let dc = unsafe { GetDC(None) };
        if dc.is_invalid() {
            return None;
        }

        let mut header = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: bitmap.bmWidth,
                biHeight: -bitmap.bmHeight,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                biSizeImage: 0,
                biXPelsPerMeter: 0,
                biYPelsPerMeter: 0,
                biClrUsed: 0,
                biClrImportant: 0,
            },
            bmiColors: [RGBQUAD::default()],
        };

        let color_lines = unsafe {
            GetDIBits(
                dc,
                icon_info.hbmColor,
                0,
                height,
                Some(color.as_mut_ptr() as *mut c_void),
                &mut header as *mut BITMAPINFO,
                DIB_RGB_COLORS,
            )
        };

        let mut mask_header = header;
        let mask_lines = unsafe {
            GetDIBits(
                dc,
                icon_info.hbmMask,
                0,
                height,
                Some(mask.as_mut_ptr() as *mut c_void),
                &mut mask_header as *mut BITMAPINFO,
                DIB_RGB_COLORS,
            )
        };
        let _ = unsafe { ReleaseDC(None, dc) };

        if color_lines != height as i32 {
            return None;
        }
        let has_mask = mask_lines == height as i32;

        for (index, pixel) in color.chunks_exact_mut(4).enumerate() {
            let alpha = pixel[3];
            pixel[3] = if alpha > 0 {
                alpha
            } else if has_mask && mask[index * 4] > 127 {
                0
            } else {
                255
            };
            pixel.swap(0, 2);
        }

        encode_png(width, height, &color)
    })();

    if !icon_info.hbmColor.is_invalid() {
        let _ = unsafe { DeleteObject(HGDIOBJ(icon_info.hbmColor.0)) };
    }
    if !icon_info.hbmMask.is_invalid() {
        let _ = unsafe { DeleteObject(HGDIOBJ(icon_info.hbmMask.0)) };
    }

    result
}

fn extract_icon_png(path: &str) -> Option<Vec<u8>> {
    if !Path::new(path).is_file() {
        return None;
    }

    let wide_path = wide(path);
    let mut info = SHFILEINFOW::default();
    let result = unsafe {
        SHGetFileInfoW(
            PCWSTR(wide_path.as_ptr()),
            FILE_ATTRIBUTE_NORMAL,
            Some(&mut info as *mut SHFILEINFOW),
            size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        )
    };

    if result == 0 || info.hIcon.is_invalid() {
        return None;
    }

    let png = icon_to_png(info.hIcon);
    unsafe {
        let _ = DestroyIcon(info.hIcon);
    }

    png
}

fn icon_data_url(path: &str) -> Option<String> {
    let png = extract_icon_png(path)?;
    Some(format!("data:image/png;base64,{}", STANDARD.encode(png)))
}

#[tauri::command]
pub async fn get_process_icon(path: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cached = icon_cache().get(&path).cloned();
        if let Some(cached) = cached {
            return Ok(cached);
        }

        let icon = icon_data_url(&path);
        icon_cache().insert(path, icon.clone());
        Ok(icon)
    })
    .await
    .map_err(|error| format!("Process icon task failed: {error}"))?
}
