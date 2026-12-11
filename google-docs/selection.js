// pairpage: the text the user has selected in the Google Doc open in this page.
// Run it in the doc's page with the browser pane's JavaScript tool. Google Docs draws its text on a canvas,
// so the page holds no selection to read; instead this asks the doc for a copy of the selection, as ⌘C
// would, into a clipboard object of its own: the user's clipboard is not touched.
(() => {
  const frame = document.querySelector('.docs-texteventtarget-iframe');
  const box = frame && frame.contentDocument.querySelector('[contenteditable]');
  if (!box) return { error: 'This page is not a Google Doc open for editing.' };
  const W = frame.contentWindow, data = new W.DataTransfer();
  box.dispatchEvent(new W.ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
  return { doc: (location.pathname.match(/\/document\/d\/([\w-]+)/) || [])[1], text: data.getData('text/plain') };
})()
