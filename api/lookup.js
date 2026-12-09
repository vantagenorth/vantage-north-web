// One function for the small read-only lookups, so the site stays under the
// Vercel Hobby limit of 12 serverless functions. vercel.json rewrites the
// public URLs here, so callers keep using them:
//   /api/project-suggest -> /api/lookup?type=project
//   /api/agent-suggest   -> /api/lookup?type=agent
//   /api/health          -> /api/lookup?type=health
const projectSuggest = require('./_lib/project-suggest');
const agentSuggest = require('./_lib/agent-suggest');
const health = require('./_lib/health');

const HANDLERS = { project: projectSuggest, agent: agentSuggest, health };

module.exports = function handler(req, res) {
  const run = HANDLERS[String(req.query?.type || '')];
  if (!run) return res.status(404).json({ error: 'Not found' });
  return run(req, res);
};
