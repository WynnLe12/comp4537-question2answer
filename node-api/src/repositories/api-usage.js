const { createTransactor } = require('./shared');

// MySQL may return an aggregate as a string. Preserve every digit for totals beyond JS's safe range.
function requestCount(value) {
  const count = Number(value);
  return Number.isSafeInteger(count) ? count : value;
}

const withRequestCount = row => ({ ...row, totalRequests: requestCount(row.totalRequests) });

function createApiUsageRepository(pool) {
  const transaction = createTransactor(pool, connection => ({ connection }));
  return {
    async increment({ userId, method, endpoint }) {
      await transaction(async ({ connection }) => {
        if (userId !== null) {
          // An account may have been deleted after authentication. Never recreate its counter.
          await connection.execute(
            `INSERT INTO node_api_user_usage (userid, total_requests)
             SELECT userid, 1 FROM qa_users WHERE userid = ?
             ON DUPLICATE KEY UPDATE total_requests = node_api_user_usage.total_requests + 1`,
            [userId]
          );
        }
        if (endpoint) {
          await connection.execute(
            `INSERT INTO node_api_endpoint_usage (method, endpoint, total_requests) VALUES (?, ?, 1)
             ON DUPLICATE KEY UPDATE total_requests = total_requests + 1`,
            [method, endpoint]
          );
        }
      });
    },
    async totalForUser(userId) {
      const [[row]] = await pool.execute(
        'SELECT total_requests FROM node_api_user_usage WHERE userid = ?', [userId]
      );
      return requestCount(row?.total_requests ?? 0);
    },
    async listEndpoints() {
      const [rows] = await pool.execute(
        'SELECT method, endpoint, total_requests AS totalRequests FROM node_api_endpoint_usage ORDER BY endpoint, method'
      );
      return rows.map(withRequestCount);
    },
    async listUsers(after, limit) {
      const [rows] = await pool.execute(
        `SELECT u.userid AS userId, u.handle, u.email, COALESCE(s.total_requests, 0) AS totalRequests
         FROM qa_users u LEFT JOIN node_api_user_usage s ON s.userid = u.userid
         WHERE u.userid > ? ORDER BY u.userid LIMIT ?`,
        [after, limit]
      );
      return rows.map(withRequestCount);
    }
  };
}

module.exports = { createApiUsageRepository };
