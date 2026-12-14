// Look a file up online. Both open the browser on the user's click and send
// nothing else: VirusTotal gets only the SHA-256, the search only the name.
import { openUrl } from "@tauri-apps/plugin-opener";
import { fileSha256 } from "@/lib/tauri";

export async function openVirusTotal(path: string) {
  const hash = await fileSha256(path);
  await openUrl(`https://www.virustotal.com/gui/file/${hash}`);
}

export async function searchWeb(path: string, company = "") {
  const name = path.split(/[\\/]/).pop() || path;
  const q = company ? `"${name}" ${company}` : `"${name}"`;
  await openUrl(`https://www.google.com/search?q=${encodeURIComponent(q)}`);
}
