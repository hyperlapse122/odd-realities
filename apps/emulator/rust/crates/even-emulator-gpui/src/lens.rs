//! The G2 lens framebuffer as a GPU image.
//!
//! GPUI samples images linearly, so the frame is expanded to the integer pixel scale it will
//! be shown at: each lens pixel becomes a `scale`×`scale` block and stays sharp.

use gpui_kit::RenderImage;
use image::{Frame, RgbaImage};

pub const LENS_W: u32 = 576;
pub const LENS_H: u32 = 288;
pub const FB4_BYTES: usize = (LENS_W * LENS_H / 2) as usize;
pub const MAX_SCALE: u32 = 8;

/// The G2 projector's native area. The framebuffer sits centered in it, so content drawn to
/// the framebuffer's edges stays clear of the area's edges.
pub const CANVAS_W: u32 = 640;
pub const CANVAS_H: u32 = 350;
pub const FRAME_X: u32 = (CANVAS_W - LENS_W) / 2;
pub const FRAME_Y: u32 = (CANVAS_H - LENS_H) / 2;

/// BGRA for each 4-bit level: black through the green of the G2's microLED.
/// The colors are the frame's data, not interface styling.
fn ramp() -> [[u8; 4]; 16] {
    let mut out = [[0, 0, 0, 0xff]; 16];
    for (level, px) in out.iter_mut().enumerate() {
        let g = (level * 17) as u8;
        *px = [g / 3, g, g / 4, 0xff];
    }
    out
}

/// Builds a `RenderImage` of `fb4` (576x288, 4 bits per pixel, high nibble on the left) at
/// `scale` image pixels per lens pixel.
pub fn render_image(fb4: &[u8], scale: u32) -> Result<RenderImage, String> {
    if fb4.len() < FB4_BYTES {
        return Err(format!(
            "lens frame has {} bytes, expected {FB4_BYTES}",
            fb4.len()
        ));
    }
    let scale = scale.clamp(1, MAX_SCALE);
    let width = LENS_W * scale;
    let ramp = ramp();
    let row_bytes = (width * 4) as usize;
    let mut row = vec![0u8; row_bytes];
    let mut data = Vec::with_capacity(row_bytes * (LENS_H * scale) as usize);
    for y in 0..LENS_H as usize {
        let line = &fb4[y * (LENS_W as usize / 2)..(y + 1) * (LENS_W as usize / 2)];
        for (i, byte) in line.iter().enumerate() {
            for (half, level) in [byte >> 4, byte & 0x0f].into_iter().enumerate() {
                let x = (i * 2 + half) * scale as usize;
                let px = ramp[level as usize];
                for dx in 0..scale as usize {
                    row[(x + dx) * 4..(x + dx) * 4 + 4].copy_from_slice(&px);
                }
            }
        }
        for _ in 0..scale {
            data.extend_from_slice(&row);
        }
    }
    let buffer = RgbaImage::from_raw(width, LENS_H * scale, data)
        .ok_or_else(|| "lens image buffer has the wrong size".to_string())?;
    Ok(RenderImage::new(vec![Frame::new(buffer)]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_each_lens_pixel_to_a_scale_block() {
        let mut fb4 = vec![0u8; FB4_BYTES];
        fb4[0] = 0xF0; // x=0 full, x=1 off
        let image = render_image(&fb4, 2).unwrap();
        let size = image.size(0);
        assert_eq!((size.width.0, size.height.0), (1152, 576));
        let bytes = image.as_bytes(0).unwrap();
        let px = |x: usize, y: usize| &bytes[(y * 1152 + x) * 4..(y * 1152 + x) * 4 + 4];
        let lit = ramp()[15];
        assert_eq!(px(0, 0), lit);
        assert_eq!(px(1, 1), lit);
        assert_eq!(px(2, 0), ramp()[0]);
        assert_eq!(px(0, 2), ramp()[0]);
    }

    #[test]
    fn rejects_a_short_frame() {
        assert!(render_image(&[0u8; 10], 1).is_err());
    }
}
