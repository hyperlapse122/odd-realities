//! Framebuffer helpers: 576x288 4-bit lens canvas, PNG writer, 4bpp BMP encoder.

use crate::errors::Result;

pub const LENS_W: usize = 576;
pub const LENS_H: usize = 288;

const FONT5X7: &[(char, [u8; 5])] = &[
    ('A', [0x7E, 0x11, 0x11, 0x11, 0x7E]),
    ('B', [0x7F, 0x49, 0x49, 0x49, 0x36]),
    ('C', [0x3E, 0x41, 0x41, 0x41, 0x22]),
    ('D', [0x7F, 0x41, 0x41, 0x41, 0x3E]),
    ('E', [0x7F, 0x49, 0x49, 0x49, 0x41]),
    ('F', [0x7F, 0x09, 0x09, 0x09, 0x01]),
    ('G', [0x3E, 0x41, 0x49, 0x49, 0x7A]),
    ('H', [0x7F, 0x08, 0x08, 0x08, 0x7F]),
    ('I', [0x00, 0x41, 0x7F, 0x41, 0x00]),
    ('J', [0x20, 0x40, 0x41, 0x3F, 0x01]),
    ('K', [0x7F, 0x08, 0x14, 0x22, 0x41]),
    ('L', [0x7F, 0x40, 0x40, 0x40, 0x40]),
    ('M', [0x7F, 0x02, 0x0C, 0x02, 0x7F]),
    ('N', [0x7F, 0x04, 0x08, 0x10, 0x7F]),
    ('O', [0x3E, 0x41, 0x41, 0x41, 0x3E]),
    ('P', [0x7F, 0x09, 0x09, 0x09, 0x06]),
    ('Q', [0x3E, 0x41, 0x51, 0x21, 0x5E]),
    ('R', [0x7F, 0x09, 0x19, 0x29, 0x46]),
    ('S', [0x46, 0x49, 0x49, 0x49, 0x31]),
    ('T', [0x01, 0x01, 0x7F, 0x01, 0x01]),
    ('U', [0x3F, 0x40, 0x40, 0x40, 0x3F]),
    ('V', [0x1F, 0x20, 0x40, 0x20, 0x1F]),
    ('W', [0x7F, 0x20, 0x18, 0x20, 0x7F]),
    ('X', [0x63, 0x14, 0x08, 0x14, 0x63]),
    ('Y', [0x07, 0x08, 0x70, 0x08, 0x07]),
    ('Z', [0x61, 0x51, 0x49, 0x45, 0x43]),
    ('0', [0x3E, 0x51, 0x49, 0x45, 0x3E]),
    ('1', [0x00, 0x42, 0x7F, 0x40, 0x00]),
    ('2', [0x42, 0x61, 0x51, 0x49, 0x46]),
    ('3', [0x21, 0x41, 0x45, 0x4B, 0x31]),
    ('4', [0x18, 0x14, 0x12, 0x7F, 0x10]),
    ('5', [0x27, 0x45, 0x45, 0x45, 0x39]),
    ('6', [0x3C, 0x4A, 0x49, 0x49, 0x30]),
    ('7', [0x01, 0x71, 0x09, 0x05, 0x03]),
    ('8', [0x36, 0x49, 0x49, 0x49, 0x36]),
    ('9', [0x06, 0x49, 0x49, 0x29, 0x1E]),
    (' ', [0, 0, 0, 0, 0]),
    ('.', [0, 0, 0x60, 0, 0]),
    (',', [0, 0, 0x50, 0x30, 0]),
    (':', [0, 0x36, 0x36, 0, 0]),
    ('-', [0x08, 0x08, 0x08, 0x08, 0x08]),
    ('_', [0x40, 0x40, 0x40, 0x40, 0x40]),
    ('/', [0x20, 0x10, 0x08, 0x04, 0x02]),
    ('!', [0, 0, 0x5F, 0, 0]),
    ('?', [0x02, 0x01, 0x51, 0x09, 0x06]),
    ('(', [0, 0x1C, 0x22, 0x41, 0]),
    (')', [0, 0x41, 0x22, 0x1C, 0]),
    ('+', [0x08, 0x08, 0x3E, 0x08, 0x08]),
    ('=', [0x14, 0x14, 0x14, 0x14, 0x14]),
    ('>', [0x41, 0x22, 0x14, 0x08, 0]),
    ('<', [0x08, 0x14, 0x22, 0x41, 0]),
    ('*', [0x14, 0x08, 0x3E, 0x08, 0x14]),
    ('%', [0x23, 0x13, 0x08, 0x64, 0x62]),
    ('#', [0x14, 0x7F, 0x14, 0x7F, 0x14]),
    ('|', [0, 0, 0x7F, 0, 0]),
    ('\'', [0, 0x05, 0x03, 0, 0]),
    ('"', [0, 0x07, 0, 0x07, 0]),
];

fn glyph(ch: char) -> [u8; 5] {
    let up = ch.to_ascii_uppercase();
    FONT5X7
        .iter()
        .find(|(c, _)| *c == up)
        .map(|(_, g)| *g)
        .unwrap_or([0x02, 0x01, 0x51, 0x09, 0x06])
}

#[derive(Debug, Clone)]
pub struct LensCanvas {
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<u8>,
}

impl Default for LensCanvas {
    fn default() -> Self {
        Self::new(LENS_W, LENS_H)
    }
}

impl LensCanvas {
    pub fn new(width: usize, height: usize) -> Self {
        Self {
            width,
            height,
            pixels: vec![0; width * height],
        }
    }

    pub fn clear(&mut self, value: u8) {
        let v = value & 0xF;
        self.pixels.fill(v);
    }

    pub fn set_pixel(&mut self, x: i64, y: i64, value: u8) {
        if x >= 0 && y >= 0 && (x as usize) < self.width && (y as usize) < self.height {
            self.pixels[y as usize * self.width + x as usize] = value & 0xF;
        }
    }

    pub fn fill_rect(&mut self, x: i64, y: i64, w: i64, h: i64, value: u8) {
        let v = value & 0xF;
        let x0 = x.max(0) as usize;
        let y0 = y.max(0) as usize;
        let x1 = ((x + w).max(0) as usize).min(self.width);
        let y1 = ((y + h).max(0) as usize).min(self.height);
        if x0 >= x1 || y0 >= y1 {
            return;
        }
        for yy in y0..y1 {
            let row = yy * self.width;
            self.pixels[row + x0..row + x1].fill(v);
        }
    }

    pub fn draw_text(
        &mut self,
        x: i64,
        y: i64,
        text: &str,
        value: u8,
        scale: i64,
        max_width: Option<i64>,
    ) -> i64 {
        let mut cx = x;
        let mut cy = y;
        for ch in text.chars() {
            if ch == '\n' {
                cy += 9 * scale;
                cx = x;
                continue;
            }
            let g = glyph(ch);
            for (col, bits) in g.iter().enumerate() {
                for row in 0..7i64 {
                    if bits & (1 << row) != 0 {
                        if scale <= 1 {
                            self.set_pixel(cx + col as i64, cy + row, value);
                        } else {
                            self.fill_rect(
                                cx + col as i64 * scale,
                                cy + row * scale,
                                scale,
                                scale,
                                value,
                            );
                        }
                    }
                }
            }
            cx += 6 * scale;
            if let Some(mw) = max_width {
                if cx - x > mw {
                    break;
                }
            }
        }
        cy + 9 * scale
    }

    pub fn to_rgb(&self, green: (u8, u8, u8), bg: (u8, u8, u8)) -> Vec<u8> {
        let mut lut = [[0u8; 3]; 16];
        for i in 0..16 {
            let f = i as f64 / 15.0;
            let bg3 = [bg.0, bg.1, bg.2];
            let fg3 = [green.0, green.1, green.2];
            for c in 0..3 {
                let a = bg3[c] as f64;
                let b = fg3[c] as f64;
                lut[i][c] = (a + (b - a) * f) as u8;
            }
        }
        let mut out = Vec::with_capacity(self.width * self.height * 3);
        for &v in &self.pixels {
            out.extend_from_slice(&lut[(v & 0xF) as usize]);
        }
        out
    }

    pub fn to_png(&self, scale: usize, green: (u8, u8, u8), bg: (u8, u8, u8)) -> Result<Vec<u8>> {
        // Defensive clamp; session/server/node boundaries reject out-of-range scales.
        let s = scale.clamp(1, 16);
        let rgb = self.to_rgb(green, bg);
        let w = self.width.saturating_mul(s);
        let h = self.height.saturating_mul(s);
        let capacity = w.saturating_mul(h).saturating_mul(3);
        let mut raw = Vec::with_capacity(capacity);
        for y in 0..self.height {
            let row = &rgb[y * self.width * 3..(y + 1) * self.width * 3];
            if s == 1 {
                raw.extend_from_slice(row);
            } else {
                let mut big = Vec::with_capacity(w * 3);
                for x in 0..self.width {
                    let px = &row[x * 3..x * 3 + 3];
                    for _ in 0..s {
                        big.extend_from_slice(px);
                    }
                }
                for _ in 0..s {
                    raw.extend_from_slice(&big);
                }
            }
        }
        let mut out = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut out, w as u32, h as u32);
            encoder.set_color(png::ColorType::Rgb);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder
                .write_header()
                .map_err(|e| crate::errors::EmulatorError::other(e.to_string()))?;
            writer
                .write_image_data(&raw)
                .map_err(|e| crate::errors::EmulatorError::other(e.to_string()))?;
        }
        Ok(out)
    }

    pub fn to_png_default(&self, scale: usize) -> Result<Vec<u8>> {
        self.to_png(scale, (0, 255, 120), (4, 10, 8))
    }

    /// Inverse of `to_4bpp`: high nibble is the left pixel.
    pub fn from_4bpp(data: &[u8]) -> Self {
        let mut canvas = Self::default();
        for (i, px) in canvas.pixels.iter_mut().enumerate() {
            let byte = data.get(i / 2).copied().unwrap_or(0);
            *px = if i % 2 == 0 { byte >> 4 } else { byte & 0xF };
        }
        canvas
    }

    pub fn to_4bpp(&self) -> Vec<u8> {
        let n = self.pixels.len();
        let mut out = vec![0u8; (n + 1) / 2];
        for i in (0..n).step_by(2) {
            let hi = self.pixels[i] & 0xF;
            let lo = if i + 1 < n {
                self.pixels[i + 1] & 0xF
            } else {
                0
            };
            out[i / 2] = (hi << 4) | lo;
        }
        out
    }
}

pub fn build_bmp4(width: usize, height: usize, source: &[u8]) -> Vec<u8> {
    crate::g2::hub::build_bmp4(width, height, source)
}
