//! "4K ULTRA HD" band for the poster of Telegram upload announcements.
//!
//! The bands are pre-rendered PNGs (`assets/telegram/`, source in
//! `scripts/telegram-band/`), so the server needs no font rendering: it only
//! builds a slightly larger black canvas, puts the band on top and the poster
//! below it inside a thin black frame. The poster is never covered.
//!
//! The rule for when a file gets the band mirrors `uhdBadge` in
//! `src/utils/techTags.ts` (the gold badge on library posters).

use image::{imageops, ImageFormat, Rgb, RgbImage};
use std::io::Cursor;

const BAND_4K: &[u8] = include_bytes!("../assets/telegram/band-4k.png");
const BAND_4K_DV: &[u8] = include_bytes!("../assets/telegram/band-4k-dv.png");
const BAND_4K_HDR10_PLUS: &[u8] = include_bytes!("../assets/telegram/band-4k-hdr10plus.png");

/// Frame around the poster, as a fraction of the poster width (each side).
const FRAME_RATIO: f32 = 0.02;
/// JPEG quality of the stamped poster.
const JPEG_QUALITY: u8 = 90;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UhdBand {
    /// "4K ULTRA HD"
    Plain,
    /// "4K ULTRA HD | DOLBY VISION" — any Dolby Vision layer.
    DolbyVision,
    /// "4K ULTRA HD | HDR10+"
    Hdr10Plus,
}

impl UhdBand {
    fn png(self) -> &'static [u8] {
        match self {
            UhdBand::Plain => BAND_4K,
            UhdBand::DolbyVision => BAND_4K_DV,
            UhdBand::Hdr10Plus => BAND_4K_HDR10_PLUS,
        }
    }
}

/// The band a file gets, from its stored resolution ("2160P", "4K", "UHD")
/// and HDR label ("DV+HDR10", "HDR10+", …). None below 2160p. 8K gets no band
/// (only a 4K one exists; the message text still says 4320p).
pub fn uhd_band(resolution: Option<&str>, hdr: Option<&str>) -> Option<UhdBand> {
    let r = resolution.unwrap_or("").trim().to_ascii_uppercase();
    let is_4k = r.contains("2160") || r == "4K" || r == "UHD";
    if !is_4k {
        return None;
    }
    let h = hdr.unwrap_or("").to_ascii_uppercase().replace(' ', "");
    let dv = h.contains("DV") || h.contains("DOLBYVISION") || h.contains("DOVI");
    // Dolby Vision wins, so the legacy "HDR10+DV" spelling (DV over HDR10)
    // never reaches the HDR10+ check.
    let hdr10_plus = h.contains("HDR10+") || h.contains("HDR10PLUS");
    Some(if dv {
        UhdBand::DolbyVision
    } else if hdr10_plus {
        UhdBand::Hdr10Plus
    } else {
        UhdBand::Plain
    })
}

/// Returns `poster` (JPEG or PNG bytes) with `band` above it and a black
/// frame around it, encoded as JPEG. Errors when the poster can't be decoded.
pub fn stamp_uhd_band(poster: &[u8], band: UhdBand) -> Result<Vec<u8>, String> {
    let poster = image::load_from_memory(poster)
        .map_err(|e| format!("poster decode failed: {e}"))?
        .to_rgb8();
    let band = image::load_from_memory_with_format(band.png(), ImageFormat::Png)
        .map_err(|e| format!("band decode failed: {e}"))?
        .to_rgb8();

    let (w, h) = poster.dimensions();
    let frame = ((w as f32) * FRAME_RATIO).round().max(1.0) as u32;
    let canvas_w = w + 2 * frame;
    let band_h = ((band.height() as f32) * (canvas_w as f32) / (band.width() as f32))
        .round()
        .max(1.0) as u32;
    let band = imageops::resize(&band, canvas_w, band_h, imageops::FilterType::Lanczos3);

    let mut canvas = RgbImage::from_pixel(canvas_w, band_h + h + frame, Rgb([0, 0, 0]));
    imageops::replace(&mut canvas, &band, 0, 0);
    imageops::replace(&mut canvas, &poster, i64::from(frame), i64::from(band_h));

    let mut out = Cursor::new(Vec::new());
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY)
        .encode_image(&canvas)
        .map_err(|e| format!("poster encode failed: {e}"))?;
    Ok(out.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn band_rule_matches_the_library_badge() {
        // Spellings stored in the library.
        assert_eq!(uhd_band(Some("2160P"), Some("DV+HDR")), Some(UhdBand::DolbyVision));
        assert_eq!(uhd_band(Some("4K"), Some("DV")), Some(UhdBand::DolbyVision));
        assert_eq!(uhd_band(Some("2160p"), Some("DV+HDR10+")), Some(UhdBand::DolbyVision));
        assert_eq!(uhd_band(Some("2160P"), Some("HDR10+")), Some(UhdBand::Hdr10Plus));
        assert_eq!(uhd_band(Some("2160P"), Some("HDR10")), Some(UhdBand::Plain));
        assert_eq!(uhd_band(Some("UHD"), None), Some(UhdBand::Plain));
        // Legacy "HDR10+DV" = Dolby Vision over HDR10.
        assert_eq!(uhd_band(Some("2160P"), Some("HDR10+DV")), Some(UhdBand::DolbyVision));
        assert_eq!(uhd_band(Some("1080P"), Some("DV")), None);
        assert_eq!(uhd_band(Some("4320P"), None), None);
        assert_eq!(uhd_band(None, Some("DV")), None);
    }

    fn sample_poster(w: u32, h: u32) -> Vec<u8> {
        let img = RgbImage::from_pixel(w, h, Rgb([200, 30, 30]));
        let mut out = Cursor::new(Vec::new());
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 90)
            .encode_image(&img)
            .expect("encode sample");
        out.into_inner()
    }

    #[test]
    fn stamped_poster_grows_and_keeps_the_poster_uncovered() {
        let stamped = stamp_uhd_band(&sample_poster(500, 750), UhdBand::DolbyVision)
            .expect("stamp");
        let img = image::load_from_memory(&stamped).expect("decode").to_rgb8();
        // 2 % frame each side → 520 wide; band 1040x140 scaled to 520 → 70 high.
        assert_eq!(img.dimensions(), (520, 70 + 750 + 10));
        // Band area is dark, poster area keeps its colour.
        let band_px = img.get_pixel(4, 4);
        assert!(band_px[0] < 40, "band corner should be black, got {band_px:?}");
        let poster_px = img.get_pixel(260, 70 + 375);
        assert!(poster_px[0] > 150 && poster_px[1] < 80, "poster centre changed: {poster_px:?}");
    }

    #[test]
    fn every_band_asset_decodes() {
        for band in [UhdBand::Plain, UhdBand::DolbyVision, UhdBand::Hdr10Plus] {
            let img = image::load_from_memory(band.png()).expect("band png");
            assert_eq!((img.width(), img.height()), (1040, 140));
        }
    }

    /// Manual look at a real poster:
    /// `POSTER_IN=poster.jpg POSTER_OUT=out.jpg cargo test --lib stamp_real_poster -- --ignored`
    #[test]
    #[ignore]
    fn stamp_real_poster() {
        let input = std::env::var("POSTER_IN").expect("POSTER_IN");
        let output = std::env::var("POSTER_OUT").expect("POSTER_OUT");
        let band = match std::env::var("POSTER_BAND").as_deref() {
            Ok("plain") => UhdBand::Plain,
            Ok("hdr10plus") => UhdBand::Hdr10Plus,
            _ => UhdBand::DolbyVision,
        };
        let bytes = std::fs::read(input).expect("read poster");
        std::fs::write(output, stamp_uhd_band(&bytes, band).expect("stamp")).expect("write");
    }

    #[test]
    fn corrupt_poster_is_an_error() {
        assert!(stamp_uhd_band(b"not an image", UhdBand::Plain).is_err());
    }
}
