// Each cloud function ships independently. Keep the request-local ids isolated across concurrent calls.
const { AsyncLocalStorage } = require('node:async_hooks');
const scope = new AsyncLocalStorage();

async function write(tx, id, data) {
  await tx.collection('teamMessages').doc(id).set({data:{...data, mailDue:data.mailDone ? Number.MAX_SAFE_INTEGER : Date.now()}});
  if (!data.mailDone) scope.getStore()?.add(id);
}

function onMessages(cloud, handler) {
  return (...args) => scope.run(new Set(), async () => {
    try {
      return await handler(...args);
    } finally {
      const ids = [...scope.getStore()];
      if (ids.length) {
        try {
          const event = {action:'dispatchMessageMail', ids:ids.slice(0,100)};
          const data = await require('./mail-auth').sign(cloud.database(),event);
          const response = await cloud.callFunction({name:'weeklySharing',data});
          if (!response.result?.ok) throw Error('DISPATCH_FAILED');
        } catch (error) {
          // The pending marker committed alongside the message survives a lost invocation.
          console.warn('Mail dispatch pending', error.code || error.name);
        }
      }
    }
  });
}
module.exports = {write, onMessages};
