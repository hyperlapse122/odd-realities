//! EvenHub 4bpp image/BMP/fragment helpers.
//!
//! Port of `even_emulator/g2/hub.py`: 118-byte header with a 16-step grey
//! palette, bottom-up 4bpp pixels with 4-byte aligned rows, tiling and
//! 4096-byte Cmd=3 image fragments plus reconstruction.

use crate::errors::{EmulatorError, Result};
use crate::util::{json_i64, json_str, value_bytes};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

pub const LENS_WIDTH: usize = 576;
pub const LENS_HEIGHT: usize = 288;
pub const TILE_WIDTH: usize = 288;
pub const TILE_HEIGHT: usize = 144;
pub const TILE_ORIGIN_Y: i64 = 32;
pub const PAGE_TILE_HEIGHT: usize = 128;
pub const PAGE_TILE_WIDTH: usize = 288;
pub const MAX_FRAGMENT_SIZE: usize = 4096;
pub const BMP_HEADER_SIZE: usize = 118;

const fn gray16_palette() -> [u8; 64] {
    let mut out = [0u8; 64];
    let mut i = 0usize;
    while i < 16 {
        let v = (i * 17) as u8;
        out[i * 4] = v;
        out[i * 4 + 1] = v;
        out[i * 4 + 2] = v;
        out[i * 4 + 3] = 0;
        i += 1;
    }
    out
}

pub const GRAY16_PALETTE: [u8; 64] = gray16_palette();

pub fn luma_index(argb: u32) -> u8 {
    let a = (argb >> 24) & 0xFF;
    if a == 0 {
        return 0;
    }
    let r = (argb >> 16) & 0xFF;
    let g = (argb >> 8) & 0xFF;
    let b = argb & 0xFF;
    let luma = (0.299 * r as f64 + 0.587 * g as f64 + 0.114 * b as f64 + 0.5) as i64;
    (luma >> 4).clamp(0, 15) as u8
}

pub fn gray_to_intensity(gray: u32) -> u8 {
    ((gray & 0xFF) >> 4).min(15) as u8
}

fn write_u16le(buf: &mut [u8], offset: usize, value: u16) {
    buf[offset..offset + 2].copy_from_slice(&value.to_le_bytes());
}

fn write_u32le(buf: &mut [u8], offset: usize, value: u32) {
    buf[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
}

fn write_i32le(buf: &mut [u8], offset: usize, value: i32) {
    buf[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
}

fn read_u16le(data: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([data[offset], data[offset + 1]])
}

fn read_u32le(data: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes([
        data[offset],
        data[offset + 1],
        data[offset + 2],
        data[offset + 3],
    ])
}

fn read_i32le(data: &[u8], offset: usize) -> i32 {
    i32::from_le_bytes([
        data[offset],
        data[offset + 1],
        data[offset + 2],
        data[offset + 3],
    ])
}

fn sample_source(source: &[u8], width: usize, height: usize, row_stride: usize) -> Result<Vec<u8>> {
    let packed_size = row_stride * height;
    let pixel_count = width * height;
    if source.len() == packed_size && source.len() != pixel_count {
        return Ok(source.to_vec());
    }
    if source.len() >= pixel_count {
        let mut out = vec![0u8; packed_size];
        for y in 0..height {
            let base = y * row_stride;
            let src_base = y * width;
            for x in 0..width {
                let mut value = source[src_base + x];
                if value > 15 {
                    value = gray_to_intensity(value as u32);
                }
                value &= 0x0F;
                let pos = base + (x >> 1);
                if x & 1 != 0 {
                    out[pos] = (out[pos] & 0xF0) | value;
                } else {
                    out[pos] = (out[pos] & 0x0F) | (value << 4);
                }
            }
        }
        return Ok(out);
    }
    if source.len() == packed_size {
        return Ok(source.to_vec());
    }
    Err(EmulatorError::protocol(format!(
        "pixel source has {} values, need {pixel_count} or {packed_size}",
        source.len()
    )))
}

fn build_bmp4_impl(
    width: usize,
    height: usize,
    sample: impl Fn(usize, usize) -> u8,
) -> Result<Vec<u8>> {
    if width == 0 || height == 0 {
        return Err(EmulatorError::protocol(format!(
            "invalid image size {width}x{height}"
        )));
    }
    if width > 0x7FFF_FFFF || height > 0x7FFF_FFFF {
        return Err(EmulatorError::protocol("image size too large"));
    }
    let bytes_per_row = (width + 1) / 2;
    let row_stride = (bytes_per_row + 3) & !3;
    let pixel_data_size = row_stride * height;
    let pixel_offset = 14 + 40 + 64;
    let file_size = pixel_offset + pixel_data_size;
    let mut buf = vec![0u8; file_size];
    buf[0] = b'B';
    buf[1] = b'M';
    write_u32le(&mut buf, 2, file_size as u32);
    write_u16le(&mut buf, 6, 0);
    write_u16le(&mut buf, 8, 0);
    write_u32le(&mut buf, 10, pixel_offset as u32);
    write_u32le(&mut buf, 14, 40);
    write_i32le(&mut buf, 18, width as i32);
    write_i32le(&mut buf, 22, height as i32);
    write_u16le(&mut buf, 26, 1);
    write_u16le(&mut buf, 28, 4);
    write_u32le(&mut buf, 30, 0);
    write_u32le(&mut buf, 34, pixel_data_size as u32);
    write_i32le(&mut buf, 38, 0);
    write_i32le(&mut buf, 42, 0);
    write_u32le(&mut buf, 46, 16);
    write_u32le(&mut buf, 50, 0);
    buf[54..118].copy_from_slice(&GRAY16_PALETTE);
    let mut top_down = vec![0u8; row_stride * height];
    for y in 0..height {
        let base = y * row_stride;
        for x in 0..width {
            let mut value = sample(x, y);
            if value > 15 {
                value = gray_to_intensity(value as u32);
            }
            value &= 0x0F;
            let pos = base + (x >> 1);
            if x & 1 != 0 {
                top_down[pos] = (top_down[pos] & 0xF0) | value;
            } else {
                top_down[pos] = (top_down[pos] & 0x0F) | (value << 4);
            }
        }
    }
    for bmp_row in 0..height {
        let src_y = height - 1 - bmp_row;
        let src = src_y * row_stride;
        let dst = pixel_offset + bmp_row * row_stride;
        buf[dst..dst + row_stride].copy_from_slice(&top_down[src..src + row_stride]);
    }
    Ok(buf)
}

/// Build a 118-byte-header 4bpp bottom-up BMP from already packed 4bpp rows
/// or a flat sequence of per-pixel intensities (0..15, or 8-bit grey).
pub fn build_bmp4(width: usize, height: usize, source: &[u8]) -> Vec<u8> {
    try_build_bmp4(width, height, source).unwrap_or_default()
}

pub fn try_build_bmp4(width: usize, height: usize, source: &[u8]) -> Result<Vec<u8>> {
    if width == 0 || height == 0 {
        return Err(EmulatorError::protocol(format!(
            "invalid image size {width}x{height}"
        )));
    }
    let bytes_per_row = (width + 1) / 2;
    let row_stride = (bytes_per_row + 3) & !3;
    let top_down = sample_source(source, width, height, row_stride)?;
    build_bmp4_from_top_down(width, height, row_stride, &top_down)
}

fn build_bmp4_from_top_down(
    width: usize,
    height: usize,
    row_stride: usize,
    top_down: &[u8],
) -> Result<Vec<u8>> {
    let pixel_data_size = row_stride * height;
    let pixel_offset = 14 + 40 + 64;
    let file_size = pixel_offset + pixel_data_size;
    let mut buf = vec![0u8; file_size];
    buf[0] = b'B';
    buf[1] = b'M';
    write_u32le(&mut buf, 2, file_size as u32);
    write_u32le(&mut buf, 10, pixel_offset as u32);
    write_u32le(&mut buf, 14, 40);
    write_i32le(&mut buf, 18, width as i32);
    write_i32le(&mut buf, 22, height as i32);
    write_u16le(&mut buf, 26, 1);
    write_u16le(&mut buf, 28, 4);
    write_u32le(&mut buf, 34, pixel_data_size as u32);
    write_u32le(&mut buf, 46, 16);
    buf[54..118].copy_from_slice(&GRAY16_PALETTE);
    for bmp_row in 0..height {
        let src_y = height - 1 - bmp_row;
        let src = src_y * row_stride;
        let dst = pixel_offset + bmp_row * row_stride;
        buf[dst..dst + row_stride].copy_from_slice(&top_down[src..src + row_stride]);
    }
    Ok(buf)
}

/// Build a BMP using a pixel sampler closure `(x, y) -> 4-bit intensity`.
pub fn build_bmp4_from_fn(
    width: usize,
    height: usize,
    source: impl Fn(usize, usize) -> u8,
) -> Vec<u8> {
    build_bmp4_impl(width, height, source).unwrap_or_default()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Bmp4Header {
    pub width: usize,
    pub height: usize,
    pub stride: usize,
    pub pixel_data_size: usize,
    pub off_bits: usize,
    pub file_size: usize,
    pub bpp: usize,
    pub palette: Vec<u8>,
}

pub fn bmp4_header(width: usize, height: usize) -> Bmp4Header {
    let bytes_per_row = (width + 1) / 2;
    let stride = (bytes_per_row + 3) & !3;
    let pixel_data = stride * height;
    Bmp4Header {
        width,
        height,
        stride,
        pixel_data_size: pixel_data,
        off_bits: BMP_HEADER_SIZE,
        file_size: BMP_HEADER_SIZE + pixel_data,
        bpp: 4,
        palette: GRAY16_PALETTE.to_vec(),
    }
}

/// Decode a 4bpp BMP into `(width, height, top-down intensity pixels 0..15)`.
pub fn decode_bmp4(bmp: &[u8]) -> Option<(usize, usize, Vec<u8>)> {
    if bmp.len() < BMP_HEADER_SIZE || &bmp[..2] != b"BM" {
        return None;
    }
    let off = read_u32le(bmp, 10) as usize;
    let width = read_i32le(bmp, 18);
    let raw_height = read_i32le(bmp, 22);
    let bpp = read_u16le(bmp, 28);
    if bpp != 4 || width <= 0 || raw_height == 0 {
        return None;
    }
    let top_down = raw_height < 0;
    let width = width as usize;
    let height = raw_height.unsigned_abs() as usize;
    let stride = (((width + 1) / 2) + 3) & !3;
    let mut pixels = vec![0u8; width * height];
    for y in 0..height {
        let src_row = if top_down { y } else { height - 1 - y };
        let base = off + src_row * stride;
        if base + stride > bmp.len() {
            return None;
        }
        for x in 0..width {
            let byte = bmp[base + (x / 2)];
            let value = if x % 2 == 0 { byte >> 4 } else { byte & 0x0F };
            pixels[y * width + x] = value;
        }
    }
    Some((width, height, pixels))
}

pub fn bmp4_to_argb(bmp: &[u8]) -> Option<(usize, usize, Vec<u32>)> {
    let (width, height, pixels) = decode_bmp4(bmp)?;
    let mut argb = Vec::with_capacity(pixels.len());
    for value in pixels {
        let v = (u32::from(value) * 17) & 0xFF;
        argb.push(0xFF00_0000 | (v << 16) | (v << 8) | v);
    }
    Some((width, height, argb))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HubTile {
    pub id: String,
    pub x: i64,
    pub y: i64,
    pub width: usize,
    pub height: usize,
    pub bmp: Vec<u8>,
    pub container_id: Option<i64>,
    pub name: Option<String>,
}

impl HubTile {
    pub fn new(
        id: impl Into<String>,
        x: i64,
        y: i64,
        width: usize,
        height: usize,
        bmp: Vec<u8>,
        container_id: Option<i64>,
        name: Option<String>,
    ) -> Self {
        let id = id.into();
        let container_id = container_id.unwrap_or_else(|| {
            let rest = id.strip_prefix('t').unwrap_or(&id);
            let mut parts = rest.split('-');
            let tx = parts.next().and_then(|s| s.parse::<i64>().ok());
            let ty = parts.next().and_then(|s| s.parse::<i64>().ok());
            match (tx, ty) {
                (Some(tx), Some(ty)) => 10 + tx + 2 * ty,
                _ => 10,
            }
        });
        let name = name.unwrap_or_else(|| format!("img{}", container_id - 10));
        Self {
            id,
            x,
            y,
            width,
            height,
            bmp,
            container_id: Some(container_id),
            name: Some(name),
        }
    }

    pub fn container_id_value(&self) -> i64 {
        self.container_id.unwrap_or(10)
    }

    pub fn container_name(&self) -> String {
        self.name
            .clone()
            .unwrap_or_else(|| format!("img{}", self.container_id_value() - 10))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ImageFragment {
    pub tile_id: String,
    pub index: usize,
    pub offset: usize,
    pub data: Vec<u8>,
    pub is_last: bool,
    pub session_id: Option<i64>,
    pub total_size: usize,
}

impl ImageFragment {
    pub fn fragment_index(&self) -> usize {
        self.index
    }
    pub fn fragment_packet_size(&self) -> usize {
        self.data.len()
    }
}

fn argb_to_tiles_impl(
    pixels: &[u32],
    src_width: usize,
    src_height: usize,
    lens_width: usize,
    lens_height: usize,
    tile_width: usize,
    tile_height: usize,
    origin_x: i64,
    origin_y: i64,
    cols: Option<usize>,
    rows: Option<usize>,
) -> Result<Vec<HubTile>> {
    if src_width == 0 || src_height == 0 {
        return Err(EmulatorError::protocol("invalid source size"));
    }
    if pixels.len() < src_width * src_height {
        return Err(EmulatorError::protocol("pixel buffer too small"));
    }
    if !(20..=288).contains(&tile_width) || !(20..=144).contains(&tile_height) {
        return Err(EmulatorError::protocol(format!(
            "tile size out of G2 limits: {tile_width}x{tile_height}"
        )));
    }
    let cols = cols.unwrap_or((lens_width + tile_width - 1) / tile_width);
    let rows = rows.unwrap_or((lens_height + tile_height - 1) / tile_height);
    let mut tiles = Vec::new();
    let mut index = 0usize;
    for ty in 0..rows {
        for tx in 0..cols {
            let tile_x = origin_x + (tx * tile_width) as i64;
            let tile_y = origin_y + (ty * tile_height) as i64;
            let bmp = build_bmp4_impl(tile_width, tile_height, |lx, ly| {
                let dx = origin_x + (tx * tile_width + lx) as i64;
                let dy = origin_y + (ty * tile_height + ly) as i64;
                let sx_raw = (dx - origin_x).max(0) as usize * src_width / lens_width;
                let sy_raw = (dy - origin_y).max(0) as usize * src_height / lens_height;
                let sx = sx_raw.min(src_width - 1);
                let sy = sy_raw.min(src_height - 1);
                luma_index(pixels[sy * src_width + sx])
            })?;
            let tile_id = format!("t{tx}-{ty}");
            tiles.push(HubTile::new(
                tile_id,
                tile_x,
                tile_y,
                tile_width,
                tile_height,
                bmp,
                Some(10 + index as i64),
                Some(format!("img{index}")),
            ));
            index += 1;
        }
    }
    Ok(tiles)
}

/// Convert ARGB pixels to a 576x288 lens grid of 288x144 tiles.
pub fn argb_to_tiles(pixels: &[u32], src_width: usize, src_height: usize) -> Result<Vec<HubTile>> {
    argb_to_tiles_with(
        pixels,
        src_width,
        src_height,
        LENS_WIDTH,
        LENS_HEIGHT,
        TILE_WIDTH,
        TILE_HEIGHT,
        0,
        0,
        None,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn argb_to_tiles_with(
    pixels: &[u32],
    src_width: usize,
    src_height: usize,
    lens_width: usize,
    lens_height: usize,
    tile_width: usize,
    tile_height: usize,
    origin_x: i64,
    origin_y: i64,
    cols: Option<usize>,
    rows: Option<usize>,
) -> Result<Vec<HubTile>> {
    argb_to_tiles_impl(
        pixels,
        src_width,
        src_height,
        lens_width,
        lens_height,
        tile_width,
        tile_height,
        origin_x,
        origin_y,
        cols,
        rows,
    )
}

pub fn argb_to_page_tiles(
    pixels: &[u32],
    src_width: usize,
    src_height: usize,
) -> Result<Vec<HubTile>> {
    argb_to_tiles_with(
        pixels,
        src_width,
        src_height,
        576,
        256,
        PAGE_TILE_WIDTH,
        PAGE_TILE_HEIGHT,
        0,
        TILE_ORIGIN_Y,
        Some(2),
        Some(2),
    )
}

pub fn gray_to_tiles(
    gray: &[u8],
    src_width: usize,
    src_height: usize,
    full_lens: bool,
) -> Result<Vec<HubTile>> {
    let take = gray.len().min(src_width * src_height);
    let mut argb = Vec::with_capacity(take);
    for &value in &gray[..take] {
        let g = value as u32;
        argb.push(0xFF00_0000 | (g << 16) | (g << 8) | g);
    }
    if full_lens {
        argb_to_tiles(&argb, src_width, src_height)
    } else {
        argb_to_page_tiles(&argb, src_width, src_height)
    }
}

pub fn sample_pixels(width: usize, height: usize) -> Vec<u32> {
    let mut pixels = Vec::with_capacity(width * height);
    for y in 0..height {
        for x in 0..width {
            let border = x < 6 || y < 6 || x + 6 >= width || y + 6 >= height;
            let cross = (x as i64 - (width / 2) as i64).abs() < 4
                || (y as i64 - (height / 2) as i64).abs() < 4;
            let v: u32 = if border || cross {
                255
            } else if (x / 24 + y / 24) % 2 == 0 {
                24
            } else {
                0
            };
            pixels.push(0xFF00_0000 | (v << 16) | (v << 8) | v);
        }
    }
    pixels
}

pub fn sample_tiles() -> Result<Vec<HubTile>> {
    let pixels = sample_pixels(LENS_WIDTH, LENS_HEIGHT);
    argb_to_tiles(&pixels, LENS_WIDTH, LENS_HEIGHT)
}

pub fn plan_fragments(
    tile_id: &str,
    bmp: &[u8],
    max_size: usize,
    session_id: Option<i64>,
) -> Result<Vec<ImageFragment>> {
    if max_size == 0 {
        return Err(EmulatorError::protocol("maxSize must be > 0"));
    }
    if bmp.is_empty() {
        return Ok(vec![ImageFragment {
            tile_id: tile_id.to_string(),
            index: 0,
            offset: 0,
            data: Vec::new(),
            is_last: true,
            session_id,
            total_size: 0,
        }]);
    }
    let count = ((bmp.len() + max_size - 1) / max_size).max(1);
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let start = i * max_size;
        let end = (start + max_size).min(bmp.len());
        out.push(ImageFragment {
            tile_id: tile_id.to_string(),
            index: i,
            offset: start,
            data: bmp[start..end].to_vec(),
            is_last: i == count - 1,
            session_id,
            total_size: bmp.len(),
        });
    }
    Ok(out)
}

pub fn iter_fragments(
    session_id: i64,
    data: &[u8],
    max_size: usize,
    tile_id: &str,
) -> Result<Vec<ImageFragment>> {
    plan_fragments(tile_id, data, max_size, Some(session_id))
}

pub fn split_tiles(tiles: &[HubTile], max_size: usize) -> Result<Vec<ImageFragment>> {
    let mut out = Vec::new();
    for tile in tiles {
        out.extend(plan_fragments(&tile.id, &tile.bmp, max_size, None)?);
    }
    Ok(out)
}

#[derive(Debug, Clone, Default)]
pub struct ReconstructState {
    total_size: Option<usize>,
    fragments: HashMap<usize, Vec<u8>>,
    #[allow(dead_code)]
    name: Option<String>,
}

/// Collect EvenHub image fragments keyed by `(container_id, session_id)`.
#[derive(Debug, Clone, Default)]
pub struct ImageReconstructor {
    pub sessions: HashMap<(i64, i64), ReconstructState>,
    pub completed: HashMap<(i64, i64), Vec<u8>>,
    pub errors: Vec<String>,
}

impl ImageReconstructor {
    pub fn new() -> Self {
        Self::default()
    }

    #[allow(clippy::too_many_arguments)]
    pub fn feed(
        &mut self,
        session_id: i64,
        fragment_index: usize,
        data: &[u8],
        total_size: Option<usize>,
        container_id: i64,
        container_name: Option<&str>,
    ) -> Option<Vec<u8>> {
        let key = (container_id, session_id);
        let state = self
            .sessions
            .entry(key)
            .or_insert_with(|| ReconstructState {
                total_size,
                fragments: HashMap::new(),
                name: container_name.map(|s| s.to_string()),
            });
        if let Some(total) = total_size {
            if state.total_size.is_none() {
                state.total_size = Some(total);
            } else if state.total_size != Some(total) {
                self.errors
                    .push("fragment size metadata mismatch".to_string());
                return None;
            }
        }
        if state.fragments.contains_key(&fragment_index) {
            self.errors
                .push(format!("duplicate fragment {fragment_index}"));
            return self.completed.get(&key).cloned();
        }
        state.fragments.insert(fragment_index, data.to_vec());
        let total = state.total_size;
        if let Some(total) = total {
            let mut indices: Vec<usize> = state.fragments.keys().copied().collect();
            indices.sort_unstable();
            let mut assembled = Vec::new();
            for i in indices {
                if let Some(chunk) = state.fragments.get(&i) {
                    assembled.extend_from_slice(chunk);
                }
            }
            if assembled.len() >= total {
                if assembled.len() != total {
                    self.errors.push("fragment total mismatch".to_string());
                    return None;
                }
                self.completed.insert(key, assembled.clone());
                return Some(assembled);
            }
        }
        None
    }

    pub fn feed_packet(&mut self, message: &Value) -> Option<Vec<u8>> {
        let get_key = |a: &str, b: &str| -> Option<&Value> {
            message
                .get(a)
                .filter(|v| !v.is_null())
                .or_else(|| message.get(b).filter(|v| !v.is_null()))
        };
        let session_id = get_key("session_id", "MapSessionId")
            .map(|v| json_i64(v).unwrap_or(0))
            .unwrap_or(0);
        let fragment_index = get_key("fragment_index", "MapFragmentIndex")
            .map(|v| json_i64(v).unwrap_or(0).max(0) as usize)
            .unwrap_or(0);
        let data = get_key("data", "MapRawData")
            .and_then(|v| value_bytes(v).ok())
            .unwrap_or_default();
        let total_size = get_key("total_size", "MapTotalSize")
            .and_then(|v| json_i64(v))
            .map(|n| n.max(0) as usize);
        let container_id = get_key("container_id", "ContainerID")
            .map(|v| json_i64(v).unwrap_or(0))
            .unwrap_or(0);
        let container_name = get_key("container_name", "ContainerName")
            .filter(|v| !v.is_null())
            .map(|v| json_str(v, ""));
        let name_ref = container_name.as_deref();
        self.feed(
            session_id,
            fragment_index,
            &data,
            total_size,
            container_id,
            name_ref,
        )
    }

    pub fn feed_fragment(
        &mut self,
        fragment: &ImageFragment,
        container_id: i64,
    ) -> Option<Vec<u8>> {
        self.feed(
            fragment.session_id.unwrap_or(0),
            fragment.index,
            &fragment.data,
            Some(fragment.total_size),
            container_id,
            Some(&fragment.tile_id),
        )
    }

    pub fn get(&self, container_id: i64, session_id: i64) -> Option<Vec<u8>> {
        self.completed.get(&(container_id, session_id)).cloned()
    }
}

pub type Reconstructor = ImageReconstructor;
