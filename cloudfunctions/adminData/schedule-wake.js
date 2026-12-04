// Business writes are already committed. The hourly repair also discovers them
// if the control-plane request fails or this invocation is interrupted.
module.exports = async function scheduleWake(cloud, lane, outcome) {
  try {
    const {result} = await cloud.callFunction({name: 'weeklySharing', data: {action: 'refreshSchedule', lane, ...(outcome ? {outcome} : {})}});
    if (!result?.ok) throw Error(result?.code || 'SCHEDULE_FAILED');
  } catch (error) {
    console.warn('Schedule repair pending', lane, error.code || error.message);
  }
};
