const form = require('./form');
const { createHash } = require('node:crypto');

function matches(current, prior) {
  if (!prior?.schema || prior.teamId !== current.teamId || prior.startDate >= current.startDate ||
      prior.supersededBy || !['open', 'closed', 'archived'].includes(prior.status)) return false;
  if (prior.templateId && current.templateId) return prior.templateId === current.templateId;
  // Older periods only stored a template name and a schema snapshot.
  return (prior.templateName || '') === (current.templateName || '') &&
    JSON.stringify(form.schema(prior.schema)) === JSON.stringify(form.schema(current.schema));
}

function build(current, prior, report, ownerId) {
  if (!matches(current, prior) || report?.status !== 'submitted' || report.teamId !== current.teamId ||
      report.ownerId !== ownerId || report.periodId !== prior._id) return null;
  const old = new Map(form.fields(prior.schema).map(f => [f.id, f]));
  const source = report.answers || {}, selected = report.selectedFields || Object.keys(source);
  const answers = {}, selectedFields = [], inheritedFields = [], images = new Map();
  const files = new Map((report.files || []).map(f => [f.id, f]));
  for (const field of form.fields(current.schema)) {
    const { id, type } = field, previous = old.get(id);
    if (!previous || previous.type !== type || previous.label !== field.label) continue;
    if (!field.required && !field.root) {
      if (!selected.includes(id) && !((previous.required || previous.root) && source[id] != null)) continue;
      selectedFields.push(id);
    }
    let value = source[id];
    if (value == null || type === 'attachment') continue;
    if (type === 'multiple') value = value.filter(option => field.options.includes(option));
    if (type === 'single' && !field.options.includes(value)) continue;
    if (type === 'text') {
      const ops = [], refs = [];
      for (const op of value.ops) {
        if (typeof op.insert === 'string') { ops.push(op); continue; }
        const file = files.get(op.insert.image.slice(10));
        if (!file?.fileID || !['png', 'jpg', 'jpeg'].includes(file.ext)) continue;
        // Independent period references share the immutable, server-frozen bytes.
        const key = [current._id, ownerId, id, file.id].join(':');
        const alias = 'wf_' + createHash('sha256').update(key).digest('hex').slice(0, 32);
        refs.push({ ...file, id: alias, fieldId: id });
        ops.push({ ...op, insert: { image: 'imc-image:' + alias } });
      }
      const text = ops.map(op => typeof op.insert === 'string' ? op.insert : '').join('');
      if (text.replace(/\n$/, '').length > field.maxLength) continue;
      value = { ops };
      refs.forEach(ref => images.set(ref.id, ref));
      if (ops.some(op => typeof op.insert !== 'string' || op.insert.trim())) inheritedFields.push(id);
    }
    answers[id] = value;
  }
  const content = form.answers(current.schema, answers, false, selectedFields);
  return { answers: content.values, selectedFields, inheritedFields, sourcePeriodId: prior._id, images };
}

module.exports = { matches, build };
