#!/usr/bin/env bash
# Regression test: the token never reaches the log and each token type is registered the right way.
# Usage: ./test_run.sh <image>
set -euo pipefail

docker run --rm --entrypoint bash "${1:?image}" -c '
set -e
mkdir -p /data /stub
printf "#!/bin/sh\necho \"\$@\" >> /tmp/calls\n" > /stub/gitlab-runner
chmod +x /stub/gitlab-runner
for t in glrt-secret123 legacysecret123; do
  : > /tmp/calls
  echo "{\"gitlab_url\":\"https://example.org/\",\"registration_token\":\"$t\",\"runner_tags\":\"ha\",\"executor\":\"shell\",\"docker_image\":\"alpine\"}" > /data/options.json
  out=$(PATH=/stub:$PATH /run.sh 2>&1)
  if grep -q secret123 <<< "$out"; then echo "FAIL: token in log"; exit 1; fi
  reg=$(head -1 /tmp/calls)
  if [[ $t == glrt-* ]]; then
    [[ $reg == *"--token $t"* && $reg != *--registration-token* && $reg != *--tag-list* ]]
  else
    [[ $reg == *"--registration-token $t"* && $reg == *"--tag-list ha"* ]]
  fi
done
echo "OK: token handling"
'
