const chats = require('../../services/assistant-chats');

Page(require('../../utils/member-page')({
  data: {},
  onLoad(options) {
    try {
      const draft = decodeURIComponent(options.prompt || '').trim();
      if (draft) chats.newChat(draft);
    } catch (_) { /* Ignore invalid navigation parameters. */ }
  }
}));
