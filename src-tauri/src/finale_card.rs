//! Landscape "FINAL DE TEMPORADA" card, sent to Telegram as a reply to the
//! announcement of the last episode of a season.
//!
//! The lettering is a pre-rendered transparent PNG (source in
//! `scripts/telegram-band/finale.html`), so the server needs no font
//! rendering: it blurs and darkens the poster as the background, puts the
//! sharp poster on the left and the lettering on the right.

use image::{imageops, GrayImage, ImageFormat, Luma, Rgb, RgbImage, RgbaImage};
use std::io::Cursor;

const TITLE: &[u8] = include_bytes!("../assets/telegram/finale-title.png");

const CARD_W: u32 = 1280;
const CARD_H: u32 = 720;
/// Space around the poster and the lettering.
const MARGIN: u32 = 64;
/// Space between the poster and the lettering.
const GAP: u32 = 64;
/// Radius of the poster's rounded corners.
const CORNER: u32 = 16;
/// How much light the blurred background keeps.
const BACKGROUND_LIGHT: f32 = 0.42;
/// The background is blurred at this width and then scaled up: same look as
/// blurring the full card, at a fraction of the work.
const BLUR_W: u32 = 160;
const BLUR_SIGMA: f32 = 6.5;
const JPEG_QUALITY: u8 = 90;

/// Builds the card from the poster (JPEG or PNG bytes), encoded as JPEG.
/// Errors when the poster can't be decoded.
pub fn render(poster: &[u8]) -> Result<Vec<u8>, String> {
    let poster = image::load_from_memory(poster)
        .map_err(|e| format!("poster decode failed: {e}"))?
        .to_rgb8();
    let title = image::load_from_memory_with_format(TITLE, ImageFormat::Png)
        .map_err(|e| format!("title decode failed: {e}"))?
        .to_rgba8();
    compose(&poster, &title)
}

/// The blurred background, the sharp poster on the left and `title` (any
/// transparent lettering) on the right, encoded as JPEG.
pub(crate) fn compose(poster: &RgbImage, title: &RgbaImage) -> Result<Vec<u8>, String> {
    let (w, h) = poster.dimensions();
    if w == 0 || h == 0 {
        return Err("poster is empty".to_string());
    }

    let mut card = background(poster);

    // Posters are 2:3; anything wider is cropped to that so the lettering
    // always has its place.
    let cover_h = CARD_H - 2 * MARGIN;
    let cover_w = CARD_W - 2 * MARGIN - GAP - title.width();
    let cover_w = (((w as f32) * (cover_h as f32) / (h as f32)).round() as u32).clamp(1, cover_w);
    let cover = image::DynamicImage::ImageRgb8(poster.clone())
        .resize_to_fill(cover_w, cover_h, imageops::FilterType::Lanczos3)
        .to_rgb8();
    let mask = rounded_mask(cover_w, cover_h, CORNER);
    for (x, y, px) in cover.enumerate_pixels() {
        blend(card.get_pixel_mut(MARGIN + x, MARGIN + y), px.0, mask.get_pixel(x, y)[0]);
    }

    let title_x = MARGIN + cover_w + GAP;
    let title_y = (CARD_H.saturating_sub(title.height())) / 2;
    for (x, y, px) in title.enumerate_pixels() {
        if let Some(under) = card.get_pixel_mut_checked(title_x + x, title_y + y) {
            blend(under, [px[0], px[1], px[2]], px[3]);
        }
    }

    let mut out = Cursor::new(Vec::new());
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY)
        .encode_image(&card)
        .map_err(|e| format!("card encode failed: {e}"))?;
    Ok(out.into_inner())
}

/// The poster filling the whole card, blurred and darkened.
fn background(poster: &RgbImage) -> RgbImage {
    let small = image::DynamicImage::ImageRgb8(poster.clone())
        .resize_to_fill(BLUR_W, BLUR_W * CARD_H / CARD_W, imageops::FilterType::Triangle)
        .to_rgb8();
    let blurred = imageops::blur(&small, BLUR_SIGMA);
    let mut full = imageops::resize(&blurred, CARD_W, CARD_H, imageops::FilterType::CatmullRom);
    for px in full.pixels_mut() {
        for c in px.0.iter_mut() {
            *c = (f32::from(*c) * BACKGROUND_LIGHT) as u8;
        }
    }
    full
}

/// Opaque rectangle with smooth rounded corners (255 = inside).
fn rounded_mask(w: u32, h: u32, radius: u32) -> GrayImage {
    let r = radius as f32;
    GrayImage::from_fn(w, h, |x, y| {
        let (px, py) = (x as f32 + 0.5, y as f32 + 0.5);
        let dx = (r - px).max(px - (w as f32 - r)).max(0.0);
        let dy = (r - py).max(py - (h as f32 - r)).max(0.0);
        let inside = (r - (dx * dx + dy * dy).sqrt() + 0.5).clamp(0.0, 1.0);
        Luma([(inside * 255.0) as u8])
    })
}

fn blend(under: &mut Rgb<u8>, over: [u8; 3], alpha: u8) {
    let a = u32::from(alpha);
    for (u, o) in under.0.iter_mut().zip(over) {
        *u = ((u32::from(o) * a + u32::from(*u) * (255 - a) + 127) / 255) as u8;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_poster(w: u32, h: u32) -> Vec<u8> {
        let img = RgbImage::from_pixel(w, h, Rgb([200, 30, 30]));
        let mut out = Cursor::new(Vec::new());
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 90)
            .encode_image(&img)
            .expect("encode sample");
        out.into_inner()
    }

    fn is_gold(px: &Rgb<u8>) -> bool {
        px[0] > 200 && px[1] > 160 && px[2] < 160
    }

    #[test]
    fn card_has_dark_background_sharp_poster_and_gold_title() {
        let card = render(&sample_poster(500, 750)).expect("render");
        let img = image::load_from_memory(&card).expect("decode").to_rgb8();
        assert_eq!(img.dimensions(), (CARD_W, CARD_H));
        let edge = img.get_pixel(8, 8);
        assert!(edge[0] < 110, "background should be darkened, got {edge:?}");
        let cover = img.get_pixel(MARGIN + 190, CARD_H / 2);
        assert!(cover[0] > 170, "poster keeps its colour, got {cover:?}");
        assert!(img.enumerate_pixels().any(|(x, _, p)| x > 522 && is_gold(p)), "no lettering");
    }

    #[test]
    fn odd_poster_shapes_leave_room_for_the_title() {
        // Landscape, very tall and tiny images must not panic or push the
        // lettering off the card.
        for (w, h) in [(1280, 720), (100, 2000), (1, 1)] {
            let card = render(&sample_poster(w, h)).expect("render");
            let img = image::load_from_memory(&card).expect("decode").to_rgb8();
            assert_eq!(img.dimensions(), (CARD_W, CARD_H));
            assert!(img.pixels().any(is_gold), "no lettering for {w}x{h}");
        }
    }

    #[test]
    fn corrupt_poster_is_an_error() {
        assert!(render(b"not an image").is_err());
    }

    /// Manual look at a real poster:
    /// `POSTER_IN=poster.jpg POSTER_OUT=out.jpg cargo test --lib render_real_finale -- --ignored`
    #[test]
    #[ignore]
    fn render_real_finale() {
        let input = std::env::var("POSTER_IN").expect("POSTER_IN");
        let output = std::env::var("POSTER_OUT").expect("POSTER_OUT");
        let bytes = std::fs::read(input).expect("read poster");
        std::fs::write(output, render(&bytes).expect("render")).expect("write");
    }
}
