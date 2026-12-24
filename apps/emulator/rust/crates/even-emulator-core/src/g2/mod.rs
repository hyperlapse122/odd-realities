pub(crate) mod case;
pub mod frame;
pub mod hub;
pub mod ota;
pub mod services;

pub(crate) const DEFAULT_MIC_GAIN: i64 = 30;

pub(crate) fn microphone_gain(payload: &serde_json::Value) -> Option<i64> {
    payload
        .get("gain")
        .and_then(serde_json::Value::as_i64)
        .filter(|gain| (0..=60).contains(gain))
}

/// The workbench level is linear: 0 mutes, 30 is unity, and 60 doubles PCM amplitude.
pub(crate) fn apply_microphone_gain(pcm: &mut [u8], gain: i64) {
    if gain == DEFAULT_MIC_GAIN {
        return;
    }
    for bytes in pcm.chunks_exact_mut(2) {
        let sample = i16::from_le_bytes([bytes[0], bytes[1]]);
        let scaled = (i64::from(sample) * gain / DEFAULT_MIC_GAIN)
            .clamp(i64::from(i16::MIN), i64::from(i16::MAX)) as i16;
        bytes.copy_from_slice(&scaled.to_le_bytes());
    }
}
