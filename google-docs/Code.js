// pairpage for Google Docs: a sidebar that marks your selection, so the agent can read it with the document.

function onOpen() {
  DocumentApp.getUi().createMenu('pairpage')
    .addItem('Open sidebar', 'showSidebar')
    .addToUi();
}

function showSidebar() {
  DocumentApp.getUi().showSidebar(
    HtmlService.createHtmlOutputFromFile('Sidebar').setTitle('pairpage'));
}

// The sidebar calls this every second: the selected text.
function getSelectionInfo() {
  var doc = DocumentApp.getActiveDocument();
  var sel = doc.getSelection();
  if (!sel) return { text: '' };
  var parts = [];
  sel.getRangeElements().forEach(function (re) {
    var el = re.getElement();
    if (!el.editAsText) return;
    var t = el.editAsText().getText();
    parts.push(re.isPartial() ? t.substring(re.getStartOffset(), re.getEndOffsetInclusive() + 1) : t);
  });
  return { text: parts.join('\n') };
}

// Mark the current selection as the named range pairpage-selection.
function markSelection() {
  var doc = DocumentApp.getActiveDocument(), sel = doc.getSelection();
  doc.getNamedRanges('pairpage-selection').forEach(function (r) { r.remove(); });
  if (!sel) return 'none';
  var rb = doc.newRange();
  sel.getRangeElements().forEach(function (re) {
    if (re.isPartial()) rb.addElement(re.getElement().asText(), re.getStartOffset(), re.getEndOffsetInclusive());
    else rb.addElement(re.getElement());
  });
  doc.addNamedRange('pairpage-selection', rb.build());
  return 'ok';
}
