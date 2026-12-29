// The storage format stays {notes, activeId}. Keep DOM state, editor history and
// reading positions out of both the backup and cross-tab conflict detection.
function decodeSaved(raw, schema) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(data?.notes)) return null;

  const seen = new Set();
  const notes = [];
  for (const note of data.notes) {
    if (typeof note?.id !== 'string' || !note.id || seen.has(note.id)) continue;
    try {
      const doc = schema.nodeFromJSON(note.content);
      doc.check();
      if (doc.type.name !== 'doc') continue;
    } catch {
      continue;
    }
    notes.push({ ...note, title: typeof note.title === 'string' ? note.title : '無題のノート' });
    seen.add(note.id);
  }
  return {
    notes,
    activeId: data.activeId,
    invalid: notes.length !== data.notes.length,
    original: data.notes,
  };
}

export function createNotebook({ schema, intro, read, write }) {
  let stored = null;
  try {
    stored = read();
  } catch {
    // A blocked storage API must not prevent the user from opening the editor.
  }
  const saved = decodeSaved(stored, schema);
  let problem =
    stored !== null && (!saved || saved.invalid) ? { kind: 'corrupt', raw: stored } : null;
  const notes = saved?.notes ?? [];
  if (!notes.length)
    notes.push({ id: crypto.randomUUID(), title: 'はじめてのノート', markdown: intro });
  let current = notes.find((note) => note.id === saved?.activeId) ?? notes[0];

  // Comparing only notes lets another tab change its selected note. Parsing
  // the old snapshot is necessary only on external changes or recovery.
  const invalidAtStart = Boolean(problem);
  function matchesStoredNotes(candidate) {
    return (
      stored !== null &&
      !invalidAtStart &&
      JSON.stringify(candidate) === JSON.stringify(JSON.parse(stored).notes)
    );
  }

  function checkStorage(raw, fromEvent = true) {
    if (problem || raw === stored) return;
    const remote = decodeSaved(raw, schema);
    if (!remote || remote.invalid) {
      problem = { kind: fromEvent ? 'conflict' : 'corrupt', raw };
    } else if (!matchesStoredNotes(remote.original)) {
      problem = { kind: 'conflict', raw };
    } else {
      stored = raw;
    }
  }

  function snapshot() {
    return { notes, activeId: current.id };
  }

  function save() {
    if (problem) return false;
    try {
      // A change can be visible before its storage event has arrived.
      checkStorage(read(), false);
      if (problem) return false;
      const raw = JSON.stringify(snapshot());
      if (raw !== stored) write(raw);
      stored = raw;
      return true;
    } catch {
      // Retain the in-memory edits and retry on the next save.
      return false;
    }
  }

  return {
    notes,
    current: () => current,
    get problem() {
      return problem;
    },
    checkStorage,
    save,
    snapshot,
    hasUnsavedNotes: () => !matchesStoredNotes(notes),
    select(note) {
      if (notes.includes(note)) current = note;
    },
    create(markdown = '', content = null) {
      current = { id: crypto.randomUUID(), title: '無題のノート', markdown, content };
      notes.unshift(current);
    },
    remove(note) {
      const index = notes.indexOf(note);
      if (index < 0 || notes.length === 1) return;
      notes.splice(index, 1);
      if (current === note) current = notes[0];
    },
  };
}
