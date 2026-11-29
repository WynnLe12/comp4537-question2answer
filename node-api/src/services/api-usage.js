const { ApiError } = require('../errors');
const { PERMIT, permitValueError } = require('../q2a/permissions');

const FREE_ALLOWANCE = 20;
const USERS_PER_PAGE = 50;

function createApiUsageService(repository, { identify }) {
  const actorFor = token => token ? identify(token) : null;
  async function requireActor(token, admin = false) {
    const actor = await actorFor(token);
    if (!actor) throw new ApiError(401, 'unauthenticated');
    if (admin && (!Number.isInteger(Number(actor.level)) || permitValueError(PERMIT.ADMINS, actor, actor.level))) {
      throw new ApiError(403, 'no_privileges');
    }
    return actor;
  }

  return {
    async recordRequest({ method, endpoint, token, actor }) {
      const identity = actor ?? await actorFor(token);
      await repository.increment({ userId: identity?.id ?? null, method, endpoint });
    },
    async recordTelegram(userId) {
      if (userId) await repository.increment({ userId });
    },
    async summary(token) {
      const actor = await requireActor(token);
      const totalRequests = await repository.totalForUser(actor.id);
      return {
        totalRequests,
        freeAllowance: FREE_ALLOWANCE,
        remainingFreeCalls: Math.max(0, FREE_ALLOWANCE - Number(totalRequests)),
        allowanceExhausted: totalRequests >= FREE_ALLOWANCE,
        allowanceExceeded: totalRequests > FREE_ALLOWANCE
      };
    },
    async endpoints(token) {
      await requireActor(token, true);
      return { endpoints: await repository.listEndpoints() };
    },
    async users(token, after = '0') {
      await requireActor(token, true);
      if (typeof after !== 'string' || !/^\d{1,10}$/.test(after) || Number(after) > 4294967295) {
        throw new ApiError(400, 'invalid_input', { after: 'invalid' });
      }
      const users = await repository.listUsers(Number(after), USERS_PER_PAGE + 1);
      const more = users.length > USERS_PER_PAGE;
      if (more) users.pop();
      return { users, nextAfter: more ? users.at(-1).userId : null };
    }
  };
}

module.exports = { createApiUsageService };
