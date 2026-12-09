export async function saveTextLocally(
  filename: string,
  content: string,
  mimeType = 'text/plain;charset=utf-8',
): Promise<boolean> {
  if (typeof window !== 'undefined' && window.reviseDesktop?.isElectron) {
    const ext = filename.split('.').pop() || 'txt';
    const res = await window.reviseDesktop.saveFileDialog({
      defaultName: filename,
      filters: [{ name: `${ext.toUpperCase()} File`, extensions: [ext] }],
      content,
    });
    return res.saved;
  }

  const blob = new Blob([content], { type: mimeType });
  triggerBrowserDownload(blob, filename);
  return true;
}

export async function saveBytesLocally(
  filename: string,
  bytes: Uint8Array,
  mimeType = 'application/zip',
): Promise<boolean> {
  if (typeof window !== 'undefined' && window.reviseDesktop?.isElectron) {
    const ext = filename.split('.').pop() || 'zip';
    const res = await window.reviseDesktop.saveFileDialog({
      defaultName: filename,
      filters: [{ name: `${ext.toUpperCase()} Archive`, extensions: [ext] }],
      content: bytes,
    });
    return res.saved;
  }

  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType });
  triggerBrowserDownload(blob, filename);
  return true;
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
