#!/bin/bash
set -e
CONFIG_PATH="/data/config.toml"
OPTIONS_PATH="/data/options.json"

# Read options from Home Assistant
if [ -f "$OPTIONS_PATH" ]; then
  GITLAB_URL=$(jq -r '.gitlab_url' "$OPTIONS_PATH")
  REGISTRATION_TOKEN=$(jq -r '.registration_token' "$OPTIONS_PATH")
  RUNNER_TAGS=$(jq -r '.runner_tags' "$OPTIONS_PATH")
  EXECUTOR=$(jq -r '.executor' "$OPTIONS_PATH")
  DOCKER_IMAGE=$(jq -r '.docker_image' "$OPTIONS_PATH")
else
  echo "ERROR: $OPTIONS_PATH not found!"
  exit 1
fi

# Never print the token: the add-on log is readable in the UI and ends up in bug reports.
echo "GITLAB_URL: $GITLAB_URL"
echo "REGISTRATION_TOKEN: ********"
echo "RUNNER_TAGS: $RUNNER_TAGS"
echo "EXECUTOR: $EXECUTOR"
echo "DOCKER_IMAGE: $DOCKER_IMAGE"

if [ -z "$GITLAB_URL" ] || [ "$GITLAB_URL" = "null" ]; then
  echo "ERROR: gitlab_url is not set!"
  exit 1
fi
if [ -z "$REGISTRATION_TOKEN" ] || [ "$REGISTRATION_TOKEN" = "null" ]; then
  echo "ERROR: registration_token is not set!"
  exit 1
fi

if [ ! -f "$CONFIG_PATH" ]; then
  echo "Registering GitLab Runner..."
  ARGS=(--non-interactive --url "$GITLAB_URL" --executor "$EXECUTOR" --config "$CONFIG_PATH")
  if [ "$EXECUTOR" = "docker" ]; then
    ARGS+=(--docker-image "$DOCKER_IMAGE")
  fi
  if [[ "$REGISTRATION_TOKEN" == glrt-* ]]; then
    # Runner authentication token: tags are set in GitLab when the runner is created
    ARGS+=(--token "$REGISTRATION_TOKEN")
  else
    echo "Using a legacy registration token. Create a runner in GitLab and use its glrt- token instead."
    ARGS+=(--registration-token "$REGISTRATION_TOKEN" --tag-list "$RUNNER_TAGS")
  fi
  gitlab-runner register "${ARGS[@]}"
fi

gitlab-runner run --config "$CONFIG_PATH"
