//! Landscape "PETICIÓN CUMPLIDA" card, sent to Telegram as a reply to the
//! announcement of an upload someone had asked for.
//!
//! Same layout as the season finale card (`finale_card`), with who asked and
//! how many voted written under the lettering. Those names change every time,
//! so they are drawn here with a bundled font (Inter, SIL OFL).

use ab_glyph::{Font, FontRef, PxScale, ScaleFont};
use image::{ImageFormat, Rgba, RgbaImage};

use crate::uploads::PeticionMark;

const TITLE: &[u8] = include_bytes!("../assets/telegram/request-title.png");
const FONT: &[u8] = include_bytes!("../assets/fonts/Inter-SemiBold.ttf");

const TEXT_PX: f32 = 54.0;
const LINE_H: u32 = 66;
/// Between the lettering and the first line.
const TEXT_GAP: u32 = 26;
const WHITE: [u8; 3] = [255, 255, 255];

pub struct Card {
    pub jpeg: Vec<u8>,
    /// The name could be written. When not (an alphabet the font lacks), the
    /// message has to say who it was.
    pub names_shown: bool,
}

/// Builds the card from the poster (JPEG or PNG bytes).
pub fn render(poster: &[u8], mark: &PeticionMark) -> Result<Card, String> {
    let poster = image::load_from_memory(poster).map_err(|e| format!("poster decode failed: {e}"))?.to_rgb8();
    let title = image::load_from_memory_with_format(TITLE, ImageFormat::Png)
        .map_err(|e| format!("title decode failed: {e}"))?
        .to_rgba8();
    let font = FontRef::try_from_slice(FONT).map_err(|e| format!("font: {e}"))?;

    let lines = mark.lines();
    let names_shown = lines.iter().all(|l| drawable(&font, l));
    let lines = if names_shown { lines } else { Vec::new() };
    let text_h = if lines.is_empty() { 0 } else { TEXT_GAP + LINE_H * lines.len() as u32 };

    let mut block = RgbaImage::new(title.width(), title.height() + text_h);
    image::imageops::replace(&mut block, &title, 0, 0);
    for (i, line) in lines.iter().enumerate() {
        let line = fit(&font, line, block.width() as f32);
        let top = title.height() + TEXT_GAP + LINE_H * i as u32;
        draw_line(&mut block, &font, &line, top as f32);
    }
    Ok(Card { jpeg: crate::finale_card::compose(&poster, &block)?, names_shown })
}

fn drawable(font: &FontRef<'_>, text: &str) -> bool {
    text.chars().all(|c| c.is_whitespace() || font.glyph_id(c).0 != 0)
}

fn width(font: &FontRef<'_>, text: &str) -> f32 {
    let font = font.as_scaled(PxScale::from(TEXT_PX));
    let mut last = None;
    text.chars().fold(0.0, |x, c| {
        let id = font.glyph_id(c);
        let kern = last.map_or(0.0, |l| font.kern(l, id));
        last = Some(id);
        x + kern + font.h_advance(id)
    })
}

/// The line, cut with "…" when it is wider than the space there is.
fn fit(font: &FontRef<'_>, text: &str, max: f32) -> String {
    if width(font, text) <= max {
        return text.to_string();
    }
    let mut cut: Vec<char> = text.chars().collect();
    while cut.pop().is_some() {
        let short = format!("{}…", cut.iter().collect::<String>().trim_end());
        if width(font, &short) <= max {
            return short;
        }
    }
    String::new()
}

fn draw_line(img: &mut RgbaImage, font: &FontRef<'_>, text: &str, top: f32) {
    let scaled = font.as_scaled(PxScale::from(TEXT_PX));
    let baseline = top + scaled.ascent();
    let mut x = 0.0;
    let mut last = None;
    for c in text.chars() {
        let id = scaled.glyph_id(c);
        x += last.map_or(0.0, |l| scaled.kern(l, id));
        last = Some(id);
        let glyph = id.with_scale_and_position(scaled.scale(), ab_glyph::point(x, baseline));
        x += scaled.h_advance(id);
        let Some(outline) = font.outline_glyph(glyph) else { continue };
        let at = outline.px_bounds().min;
        outline.draw(|gx, gy, cover| {
            let (px, py) = (at.x + gx as f32, at.y + gy as f32);
            if px < 0.0 || py < 0.0 {
                return;
            }
            if let Some(p) = img.get_pixel_mut_checked(px as u32, py as u32) {
                let alpha = (cover.clamp(0.0, 1.0) * 255.0) as u8;
                if alpha > p[3] {
                    *p = Rgba([WHITE[0], WHITE[1], WHITE[2], alpha]);
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn poster() -> Vec<u8> {
        let img = image::RgbImage::from_pixel(500, 750, image::Rgb([200, 30, 30]));
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, ImageFormat::Png).expect("encode sample");
        out.into_inner()
    }

    fn mark(name: Option<&str>, others: i64) -> PeticionMark {
        PeticionMark { asked_by: name.map(String::from), others }
    }

    fn white_pixels(card: &Card) -> usize {
        let img = image::load_from_memory(&card.jpeg).expect("decode").to_rgb8();
        assert_eq!(img.dimensions(), (1280, 720));
        img.pixels().filter(|p| p.0.iter().all(|&c| c > 240)).count()
    }

    #[test]
    fn writes_who_asked_and_how_many_voted() {
        let none = render(&poster(), &mark(None, 0)).expect("render");
        let one = render(&poster(), &mark(Some("ana"), 0)).expect("render");
        let both = render(&poster(), &mark(Some("ana"), 3)).expect("render");
        assert!(none.names_shown && one.names_shown && both.names_shown);
        assert_eq!(white_pixels(&none), 0);
        assert!(white_pixels(&one) > 500);
        assert!(white_pixels(&both) > white_pixels(&one));
    }

    #[test]
    fn long_names_are_cut_and_unknown_letters_are_left_to_the_message() {
        let font = FontRef::try_from_slice(FONT).expect("font");
        let long = fit(&font, &format!("La pidió {}", "m".repeat(64)), 684.0);
        assert!(long.ends_with('…') && width(&font, &long) <= 684.0);
        assert!(drawable(&font, "La pidió Iñaki_Ünal-99"));
        let card = render(&poster(), &mark(Some("名前"), 2)).expect("render");
        assert!(!card.names_shown);
        assert_eq!(white_pixels(&card), 0);
    }

    #[test]
    fn corrupt_poster_is_an_error() {
        assert!(render(b"not an image", &mark(None, 0)).is_err());
    }

    /// Manual look at a real poster:
    /// `POSTER_IN=poster.png POSTER_OUT=out.jpg cargo test --lib render_real_request -- --ignored`
    #[test]
    #[ignore]
    fn render_real_request() {
        let bytes = std::fs::read(std::env::var("POSTER_IN").expect("POSTER_IN")).expect("read poster");
        let card = render(&bytes, &mark(Some("ana"), 3)).expect("render");
        std::fs::write(std::env::var("POSTER_OUT").expect("POSTER_OUT"), card.jpeg).expect("write");
    }
}
