if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted')
  throw Error('Use the hosted Check plugin package workflow. For development, run npm run build.')
