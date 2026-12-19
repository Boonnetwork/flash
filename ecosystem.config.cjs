// PM2 process definitions for a single-server deployment.
// Usage: pm2 start ecosystem.config.cjs && pm2 save
module.exports = {
  apps: [
    {
      name: 'flasharb-backend',
      cwd: './backend',
      script: 'node',
      args: 'dist/src/index.js',
      // For a source checkout without a build step, use instead:
      // script: 'npx', args: 'tsx src/index.ts',
      env: { NODE_ENV: 'production', PORT: 4000 },
      max_memory_restart: '500M',
      // Never run the trading backend in cluster mode: nonce state is in-process.
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      restart_delay: 3000,
    },
    {
      name: 'flasharb-frontend',
      cwd: './frontend',
      script: 'npx',
      args: 'next start -p 3000',
      env: { NODE_ENV: 'production' },
      max_memory_restart: '400M',
      instances: 1,
      exec_mode: 'fork',
    },
  ],
}
