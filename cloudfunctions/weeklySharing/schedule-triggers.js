const ENV = 'well-leopon-d5glrufc6e4fd4413';
module.exports = manager => {
  const api = manager.commonService('scf');
  const call = (Action, FunctionName, args) => api.call({Action, Param: {Namespace: ENV, FunctionName, ...args}});
  return {
    async list(target) {
      const {Triggers} = await call('ListTriggers', target, {Limit: 100});
      return Triggers.map(t => t.TriggerName);
    },
    // The batch API replaces the function's timers, including the hourly guard.
    create(target, name, cron) {
      return call('CreateTrigger', target, {TriggerName: name, Type: 'timer', Enable: 'OPEN', TriggerDesc: cron});
    },
    remove(target, name) {
      return call('DeleteTrigger', target, {TriggerName: name, Type: 'timer'});
    }
  };
};
