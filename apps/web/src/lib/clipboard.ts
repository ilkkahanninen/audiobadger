/**
 * Copies text; false if the browser didn't allow it. Guests' pages are plain http on the local
 * network, where the Clipboard API isn't available, so it falls back to selecting the text and
 * the copy command. Call it from a tap or click. `within` must be able to hold the selection:
 * while a modal dialog is open, the rest of the page is inert, so pass the dialog.
 */
export async function copyText(text: string, within: HTMLElement = document.body): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back below.
    }
  }
  const span = document.createElement('span');
  span.textContent = text;
  span.style.cssText =
    'position:fixed;top:0;left:0;clip:rect(0,0,0,0);white-space:pre;user-select:text;-webkit-user-select:text';
  within.append(span);
  const selection = getSelection();
  const range = document.createRange();
  range.selectNodeContents(span);
  selection?.removeAllRanges();
  selection?.addRange(range);
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  selection?.removeAllRanges();
  span.remove();
  return copied;
}
