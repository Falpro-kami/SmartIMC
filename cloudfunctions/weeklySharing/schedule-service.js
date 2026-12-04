const Manager = require('@cloudbase/manager-node');
const { scheduler, TARGETS } = require('./schedule');
const manager = new Manager({envId: 'well-leopon-d5glrufc6e4fd4413', region: 'ap-shanghai', timeout: 10000});
module.exports = db => {
  const refresh = scheduler(db, require('./schedule-triggers')(manager));
  return {
    refresh,
    async repair() {
      const results = await Promise.allSettled(Object.keys(TARGETS).map(lane => refresh(lane)));
      const failed = results.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
      return {ok: true, lanes: results.map(result => result.value)};
    }
  };
};
