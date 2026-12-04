use std::path::{Path, PathBuf};

pub(crate) const DIMENSION: usize = 512;
pub(crate) const UNAVAILABLE: &str = "The macOS English sentence model is unavailable.";

pub(crate) fn index_path(library: &Path) -> PathBuf {
    // Model, language, and revision define the vector space, even at the same dimension.
    library
        .join(".local.nosync")
        .join("rag_apple_sentence_en_v1")
}

pub(crate) async fn check_available() -> Result<(), String> {
    embed_query("Research papers").await.map(|_| ())
}

pub(crate) async fn embed_query(text: &str) -> Result<Vec<f32>, String> {
    embed_batch(vec![text.to_owned()])
        .await?
        .pop()
        .ok_or_else(|| "The macOS sentence model returned no vector.".into())
}

pub(crate) async fn embed_batch(texts: Vec<String>) -> Result<Vec<Vec<f32>>, String> {
    tokio::task::spawn_blocking(move || platform_embed(&texts))
        .await
        .map_err(|error| format!("The local embedding task failed: {error}"))?
}

#[cfg(target_os = "macos")]
fn platform_embed(texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
    use objc::runtime::{BOOL, Object, YES};
    use objc::{class, msg_send, sel, sel_impl};

    #[link(name = "NaturalLanguage", kind = "framework")]
    unsafe extern "C" {
        static NLLanguageEnglish: *const Object;
    }

    // Keep each model and its autoreleased strings on the blocking thread that uses them.
    objc::rc::autoreleasepool(|| unsafe {
        let revision = 1usize;
        let model: *mut Object = msg_send![class!(NLEmbedding), sentenceEmbeddingForLanguage: NLLanguageEnglish revision: revision];
        if model.is_null() {
            return Err(UNAVAILABLE.into());
        }
        let dimension: usize = msg_send![model, dimension];
        if dimension != DIMENSION {
            return Err(UNAVAILABLE.into());
        }

        texts
            .iter()
            .map(|text| {
                objc::rc::autoreleasepool(|| {
                    const UTF8_ENCODING: usize = 4;
                    let string: *mut Object = msg_send![class!(NSString), alloc];
                    let string: *mut Object = msg_send![string, initWithBytes: text.as_ptr()
                    length: text.len() encoding: UTF8_ENCODING];
                    if string.is_null() {
                        return Err("Could not read text for the macOS sentence model.".into());
                    }
                    let string: *mut Object = msg_send![string, autorelease];
                    let mut vector = vec![0.0f32; DIMENSION];
                    let success: BOOL =
                        msg_send![model, getVector: vector.as_mut_ptr() forString: string];

                    // Unit vectors let the existing LanceDB L2 search rank by cosine similarity.
                    let norm = vector.iter().map(|value| value * value).sum::<f32>().sqrt();
                    if success != YES || !norm.is_finite() || norm == 0.0 {
                        return Err("The macOS sentence model could not embed this text.".into());
                    }
                    for value in &mut vector {
                        *value /= norm;
                    }
                    Ok(vector)
                })
            })
            .collect()
    })
}

#[cfg(not(target_os = "macos"))]
fn platform_embed(_texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
    Err(UNAVAILABLE.into())
}
