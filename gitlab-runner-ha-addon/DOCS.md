# GitLab Runner Add-on Documentation

This add-on runs a GitLab Runner inside Home Assistant Supervisor. Configure it with your runner authentication token and GitLab URL to register the runner automatically on first start.

## Options
- `registration_token`: runner authentication token (`glrt-...`), created in GitLab under CI/CD, Runners. A legacy registration token still works where GitLab allows it.
- `gitlab_url`: GitLab instance URL
- `runner_tags`: Tags for the runner (legacy registration token only; with `glrt-` set the tags in GitLab)
- `executor`: Executor type (shell, docker, etc.)

## Data
All persistent data is stored in `/data`.
