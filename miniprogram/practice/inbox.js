module.exports = function inbox(leader = false) {
  const now = Date.now();
  let rows = [
    {
      id: 'report',
      title: '周报待提交',
      body: '本期周报已开放，请填写本周进展。',
      createdMs: now,
      read: false
    },
    {
      id: 'notice',
      title: '团队公告',
      body: '周三设备校准安排已发布。',
      createdMs: now - 3600000,
      read: false
    },
    {
      id: 'earlier',
      title: '团队公告',
      body: '请查阅本周设备使用安排。',
      createdMs: now - 86400000,
      read: true
    }
  ];
  if (leader) rows = [{id:'leave', title:'请假待审批', body:'一位成员向你提交了请假申请。', createdMs:now, read:false}];
  const counts = () => ({
    hasUnread: rows.some((row) => !row.read),
    unreadCount: rows.filter((row) => !row.read).length
  });
  return {
    messages: async (offset) => ({
      messages: rows.slice(offset).map((row) => ({ ...row })),
      nextOffset: rows.length,
      hasMore: false,
      ...counts()
    }),
    readMessage: async (id) => {
      rows.forEach((row) => {
        if (row.id === id) row.read = true;
      });
      return counts();
    },
    readAllMessages: async (_, after, ids) => {
      const readIds = rows.filter((row) => !row.read && (!ids || ids.includes(row.id))).map((row) => row.id);
      rows.forEach((row) => {
        if (readIds.includes(row.id)) row.read = true;
      });
      return { readIds, hasMore: false, ...counts() };
    },
    deleteMessages: async (ids) => {
      rows = rows.filter((row) => !ids.includes(row.id));
      return counts();
    },
    openMessage: async (id) => ({
      url: leader ? '/pages/leave/index?practice=approve&nested=1' :
        '/pages/module/index?' +
        (id === 'report' ? 'id=weekly&practice=report' : 'id=announcements&practice=notice') +
        '&nested=1'
    })
  };
};
