import { Fragment } from '@tiptap/pm/model';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { liftListItem } from '@tiptap/pm/schema-list';
import { closeHistory } from '@tiptap/pm/history';
import { canJoin } from '@tiptap/pm/transform';

export function currentListType(editor) {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const type = $from.node(depth).type.name;
    if (type === 'bulletList' || type === 'orderedList') return type;
  }
  return null;
}
function indentAcrossListBoundary({ tr }) {
  const { $from, $to } = tr.selection;
  const range = $from.blockRange($to, (node) => node.firstChild?.type.name === 'listItem');
  if (!range || range.startIndex !== 0) return false;
  const boundary = $from.before(range.depth),
    previous = tr.doc.resolve(boundary).nodeBefore;
  if (!previous || !['bulletList', 'orderedList'].includes(previous.type.name)) return false;
  const list = range.parent,
    last = previous.lastChild,
    nested = last.lastChild;
  const selectedSize = range.end - range.start,
    selected = list.content.cut(0, selectedSize);
  const merge = nested.type === list.type;
  const nestedList = merge
    ? nested.copy(nested.content.append(selected))
    : list.type.create(null, selected);
  const lastContent = last.content
    .cut(0, last.content.size - (merge ? nested.nodeSize : 0))
    .append(Fragment.from(nestedList));
  const updatedPrevious = previous.copy(
    previous.content
      .cut(0, previous.content.size - last.nodeSize)
      .append(Fragment.from(last.copy(lastContent))),
  );
  const replacement = [updatedPrevious];
  if (range.endIndex < list.childCount) {
    // Keep the numbering of untouched following items in a separate ordered list.
    const attrs =
      list.type.name === 'orderedList'
        ? { ...list.attrs, start: list.attrs.start + range.endIndex }
        : list.attrs;
    replacement.push(list.type.create(attrs, list.content.cut(selectedSize)));
  }
  const previousStart = boundary - previous.nodeSize;
  const lastStart = previousStart + 1 + previous.content.size - last.nodeSize;
  const selectedStart =
    lastStart + 1 + last.content.size + (merge ? -nested.nodeSize + 1 + nested.content.size : 1);
  const { anchor, head } = tr.selection,
    delta = selectedStart - range.start;
  // Move the selected items as one undoable change, with their children and marks.
  tr.replaceWith(previousStart, boundary + list.nodeSize, Fragment.fromArray(replacement));
  tr.setSelection(TextSelection.create(tr.doc, anchor + delta, head + delta));
  return true;
}

// Collect the whole gesture in one transaction. Never dispatch a partial lift.
function liftToText({ tr, editor }) {
  const item = editor.schema.nodes.listItem;
  const lift = liftListItem(item);
  do {
    // Each lift maps positions from its own starting document. Reusing the
    // preceding lift's mapping can make a later lift address the wrong item.
    const state = EditorState.create({ doc: tr.doc, selection: tr.selection });
    const ok = lift(state, (change) => {
      for (const step of change.steps) tr.step(step);
    });
    if (!ok || tr.selection.$from.depth >= state.selection.$from.depth) return false;
  } while (
    tr.selection.$from.blockRange(tr.selection.$to, (node) => node.firstChild?.type === item)
  );
  return true;
}

function applyFormat(editor, action, chain) {
  const list = currentListType(editor);
  const level = editor.getAttributes('heading').level || 0;
  switch (action) {
    case 'heading':
      if (list) chain.command(liftToText);
      if (level >= 3) chain.setParagraph();
      else chain.setHeading({ level: level + 1 });
      break;
    case 'bullet':
    case 'ordered':
      if (list === (action === 'bullet' ? 'bulletList' : 'orderedList')) {
        chain.command(liftToText);
      } else if (action === 'bullet') chain.toggleBulletList();
      else chain.toggleOrderedList();
      break;
    case 'indent':
      if (list)
        chain.first(({ commands }) => [
          indentAcrossListBoundary,
          () => commands.sinkListItem('listItem'),
        ]);
      else chain.toggleBulletList();
      break;
    case 'outdent':
      if (list) chain.liftListItem('listItem');
      else if (level) chain.setParagraph();
      else return false;
      break;
    case 'bold':
      chain.toggleBold();
      break;
    default:
      return false;
  }
  return chain.run();
}

export function formatDocument(editor, action, commands = editor.chain()) {
  const ok = commands
    .command(({ tr, chain }) => {
      // Test the result before the outer chain dispatches. A failed toggle can
      // already have cleared nodes when a selection crosses separate lists.
      const applied = applyFormat(editor, action, chain());
      if (!applied) tr.setMeta('preventDispatch', true);
      else closeHistory(tr);
      return applied;
    })
    .run();
  // A character typed immediately after formatting gets its own undo group.
  if (ok) editor.view.dispatch(closeHistory(editor.state.tr));
  return ok;
}

export function deleteEmptyListParent(view) {
  const { state } = view,
    { $cursor } = state.selection;
  if (
    !$cursor ||
    $cursor.parent.type.name !== 'paragraph' ||
    $cursor.parent.content.size ||
    $cursor.depth < 3
  )
    return false;
  const itemDepth = $cursor.depth - 1,
    listDepth = itemDepth - 1;
  const item = $cursor.node(itemDepth);
  if (item.type.name !== 'listItem' || $cursor.index(itemDepth) !== 0 || item.childCount < 2)
    return false;
  // Limit this to an empty label followed by sublists; ordinary text deletion stays native.
  for (let i = 1; i < item.childCount; i++)
    if (!['bulletList', 'orderedList'].includes(item.child(i).type.name)) return false;
  const paragraphStart = $cursor.before();
  const tr = state.tr;
  let cursor = $cursor;
  if (cursor.index(listDepth) === 0 && cursor.node(listDepth).type.name === 'bulletList') {
    const boundary = cursor.before(listDepth),
      previous = tr.doc.resolve(boundary).nodeBefore;
    if (
      previous?.type.name === 'bulletList' &&
      previous.sameMarkup(cursor.node(listDepth)) &&
      canJoin(tr.doc, boundary)
    ) {
      tr.join(boundary);
      cursor = tr.doc.resolve(tr.mapping.map($cursor.pos));
    }
  }
  if (cursor.index(listDepth) === 0) {
    // A first item has no preceding parent to absorb its children at the same depth.
    // Keep the structure intact and move into the children instead of promoting them.
    tr.setSelection(
      TextSelection.near(
        tr.doc.resolve(tr.mapping.map(paragraphStart + $cursor.parent.nodeSize)),
        1,
      ),
    );
  } else {
    const itemStart = cursor.before(itemDepth);
    if (!canJoin(tr.doc, itemStart)) return false;
    // Join the two sibling items, then remove only the empty paragraph. The sublists
    // remain children of an item at exactly the same depth, including all descendants.
    tr.join(itemStart);
    const emptyStart = tr.mapping.map(paragraphStart);
    tr.delete(emptyStart, emptyStart + $cursor.parent.nodeSize);
    const $boundary = tr.doc.resolve(emptyStart);
    if (
      $boundary.nodeBefore?.type.name === 'bulletList' &&
      $boundary.nodeAfter?.type.name === 'bulletList' &&
      $boundary.nodeBefore.sameMarkup($boundary.nodeAfter) &&
      canJoin(tr.doc, emptyStart)
    )
      tr.join(emptyStart);
    tr.setSelection(TextSelection.near(tr.doc.resolve(tr.mapping.map($cursor.pos)), 1));
  }
  view.dispatch(closeHistory(tr).scrollIntoView());
  return true;
}
