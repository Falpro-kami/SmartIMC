const scenes = require('./scenes');

// Production and rehearsal mount the same native component. Only its data and effects differ.
module.exports = function withPractice(kind, definition) {
  const wrap = (group, lifecycle) =>
    Object.fromEntries(
      Object.entries(group || {}).map(([name, original]) => [
        name,
        function (...args) {
          const flow = this.properties?.practiceFlow;
          if (!flow) return original.apply(this, args);
          if (
            kind === 'assistant-panel' &&
            ['place', 'keyboardChange', 'dismissKeyboard', 'collapse', 'ready'].includes(name)
          )
            return original.apply(this, args);
          if (lifecycle) {
            if (name === 'attached') scenes.mount(this, kind, flow, this.properties.practiceDetail);
            return;
          }
          return scenes.interact(this, name, args[0]);
        }
      ])
    );
  return {
    ...definition,
    properties: { ...definition.properties, practiceFlow: String, practiceDetail: Boolean },
    lifetimes: wrap(definition.lifetimes, true),
    pageLifetimes: wrap(definition.pageLifetimes, true),
    observers: wrap(definition.observers, true),
    methods: {
      ...wrap(definition.methods, false),
      guideScrolled() { if (this.data.practiceFocus) this.selectComponent('#guide-callout')?.schedule(); }
    }
  };
};
