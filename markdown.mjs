export function download(text, name, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function unsupportedMarkdown(parser, source) {
  const tokens = parser.lexer(source);
  let unsupported = false;
  parser.walkTokens(tokens, (token) => {
    if (
      ['table', 'image', 'html'].includes(token.type) ||
      (token.type === 'list_item' && token.task) ||
      (token.type === 'heading' && token.depth > 3)
    )
      unsupported = true;
  });
  return unsupported;
}

export function bindMarkdownFiles({ editor, current, newNote, sync, toast }) {
  const $ = (selector) => document.querySelector(selector);
  $('#export').onclick = () => {
    sync();
    $('#export-dialog').showModal();
  };
  $('#download').onclick = () => {
    const filename = current().title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_') || 'note';
    download(editor.getMarkdown() + '\n', filename + '.md', 'text/markdown');
    $('#export-dialog').close();
    toast('Markdownのダウンロードを開始しました');
  };
  $('#copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(editor.getMarkdown());
      $('#export-dialog').close();
      toast('Markdownをコピーしました');
    } catch {
      toast('コピーできません。ダウンロードをお使いください。');
    }
  };
  $('#import-note').onclick = () => $('#file-input').click();
  $('#file-input').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      if (file.size > 2000000) {
        toast('2MB以下のファイルを選んでください');
        return;
      }
      const source = await file.text();
      if (unsupportedMarkdown(editor.markdown.instance, source)) {
        $('#unsupported-dialog').showModal();
        return;
      }
      const content = editor.markdown.parse(source);
      editor.schema.nodeFromJSON(content).check();
      newNote(source, content);
      toast('Markdownを読み込みました');
    } catch {
      toast('ファイルを読み込めませんでした');
    } finally {
      e.target.value = '';
    }
  };
}
