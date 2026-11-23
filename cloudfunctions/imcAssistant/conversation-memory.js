const KEEP_TURNS = 5;
const SUMMARY_BATCH = 8;
const MIN_SUMMARY_BATCH = 3;
const MAX_MEMORY_CHARS = 2400;
const EMPTY = { through: 0, text: '' };

module.exports = async function prepareMemory(db, threadId, thread, apiKey, summarize) {
  const stored = thread.memory;
  const memory = Number.isSafeInteger(stored?.through) && stored.through > 0 && stored.through <= thread.count &&
    typeof stored.text === 'string' ? stored : EMPTY;
  const cutoff = thread.count - KEEP_TURNS;
  if (!summarize || cutoff - memory.through < MIN_SUMMARY_BATCH) return memory;

  try {
    const { data } = await db.collection('assistantTurns').where({ threadId, sequence: db.command.gt(memory.through) })
      .orderBy('sequence', 'asc').limit(SUMMARY_BATCH).get();
    const rows = data.filter(turn => turn.sequence <= cutoff);
    if (!rows.length) return memory;
    const turns = rows.map(turn => ({
      user: turn.prompt,
      ...(turn.file ? { attachment: turn.file.name } : turn.image ? { attachment: '图片' } : {}),
      ...(turn.refs?.length ? {} : { assistant: turn.reply.slice(0, 2400) })
    }));
    const text = await summarize(apiKey, memory.text, turns);
    return typeof text === 'string' && text.trim() ? { through: rows.at(-1).sequence, text: text.trim().slice(0, MAX_MEMORY_CHARS) } : memory;
  } catch (_) {
    return memory;
  }
};
