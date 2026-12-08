// Saving what a section shows (the System spec sheet): a vector PDF printed by
// WebView2 itself (`@media print` in index.css decides what goes on paper) and
// raw bytes for an image rendered by the page. Paths come from the save dialog.
use base64::Engine;
use std::sync::mpsc;
use std::time::Duration;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment6, ICoreWebView2_7, COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT,
};
use webview2_com::PrintToPdfCompletedHandler;
use wv_core::{Interface, HSTRING};

fn err(e: wv_core::Error) -> String {
    e.message().to_string()
}

/// Print the window's page to a PDF at `path`. WebView2 only prints from the
/// UI thread and reports back through a callback, so this waits on a channel.
#[tauri::command]
pub async fn export_pdf(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    let fail = tx.clone();
    window
        .with_webview(move |wv| {
            let started = (|| -> Result<(), String> {
                unsafe {
                    let core = wv.controller().CoreWebView2().map_err(err)?;
                    let core7: ICoreWebView2_7 = core.cast().map_err(err)?;
                    let env6: ICoreWebView2Environment6 = wv.environment().cast().map_err(err)?;
                    let settings = env6.CreatePrintSettings().map_err(err)?;
                    settings.SetOrientation(COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT).map_err(err)?;
                    // no browser header/footer (URL, date); keep the cards' fills
                    settings.SetShouldPrintHeaderAndFooter(false).map_err(err)?;
                    settings.SetShouldPrintBackgrounds(true).map_err(err)?;
                    let handler = PrintToPdfCompletedHandler::create(Box::new(move |res, ok| {
                        let _ = tx.send(if res.is_ok() && ok {
                            Ok(())
                        } else {
                            Err(format!("PrintToPdf: {res:?}"))
                        });
                        Ok(())
                    }));
                    core7
                        .PrintToPdf(&HSTRING::from(path.as_str()), &settings, &handler)
                        .map_err(err)?;
                }
                Ok(())
            })();
            if let Err(e) = started {
                let _ = fail.send(Err(e));
            }
        })
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(Duration::from_secs(60)).map_err(|_| "el PDF no terminó".to_string())?
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Write base64-encoded bytes (an image the page rendered) to `path`.
#[tauri::command]
pub async fn save_bytes(path: String, data: String) -> Result<(), String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|e| e.to_string())?;
    std::fs::write(path, bytes).map_err(|e| e.to_string())
}
