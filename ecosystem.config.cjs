/**
 * PM2 ecosystem for Vitaran Learning only.
 * Deploy with: pm2 startOrReload /srv/apps/vitaranlearning/ecosystem.config.cjs --only vitaranlearning-api
 *              pm2 startOrReload /srv/apps/vitaranlearning/ecosystem.config.cjs --only vitaranlearning-web
 * Never use `pm2 restart all` for app deploys.
 *
 * Builds happen in /srv/apps/vitaranlearning/.deploy-stage (see scripts/vps-deploy.sh)
 * so live node_modules/.next/dist stay intact until cutover.
 */
module.exports = {
  apps: [
    {
      name: "vitaranlearning-api",
      cwd: "/srv/apps/vitaranlearning/backend",
      script: "dist/server.js",
      interpreter: "node",
      instances: 1,
      exec_mode: "fork",
      env: {
        NODE_ENV: "production",
        // PDF bytes + page render peaks; sheet images spill to disk so 500-page batches fit.
        NODE_OPTIONS: "--max-old-space-size=4096",
        // Under the API cwd (gitignored + git-clean excluded) so PM2 reload keeps PDF batches.
        OMR_DATA_DIR: "/srv/apps/vitaranlearning/backend/data/omr",
      },
      max_memory_restart: "5G",
      kill_timeout: 10_000,
      listen_timeout: 15_000,
      time: true,
      error_file: "/home/icape/.pm2/logs/vitaranlearning-api-error.log",
      out_file: "/home/icape/.pm2/logs/vitaranlearning-api-out.log",
      merge_logs: true,
    },
    {
      name: "vitaranlearning-web",
      cwd: "/srv/apps/vitaranlearning/frontend",
      script: "node_modules/next/dist/bin/next",
      args: "start -H 127.0.0.1 -p 3001",
      interpreter: "node",
      instances: 1,
      exec_mode: "fork",
      env: {
        NODE_ENV: "production",
        PORT: "3001",
      },
      max_memory_restart: "1G",
      kill_timeout: 10_000,
      listen_timeout: 15_000,
      time: true,
      error_file: "/home/icape/.pm2/logs/vitaranlearning-web-error.log",
      out_file: "/home/icape/.pm2/logs/vitaranlearning-web-out.log",
      merge_logs: true,
    },
  ],
};
