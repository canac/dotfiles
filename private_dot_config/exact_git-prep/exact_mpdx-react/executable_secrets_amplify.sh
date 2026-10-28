#!/usr/bin/env bash
set -euo pipefail

export AWS_PROFILE=mpdx-amplify
(aws sts get-caller-identity || aws sso login) &>/dev/null &&
aws amplify get-app --app-id d3dytjb8adxkk5 | jq --raw-output '
  .app.environmentVariables |
  with_entries(select(.key | IN(
    "CROWDIN_API_TOKEN",
    "GOOGLE_MAPS_API_KEY",
    "HELPJUICE_CATEGORY_ID",
    "HELPJUICE_KNOWLEDGE_BASE_URL",
    "HELPJUICE_ORIGIN",
    "HELPJUICE_PARENT_CATEGORY",
    "HELPJUICE_SUBDOMAIN",
    "HELP_URL_COACHING_ACTIVITY",
    "HELP_URL_COACHING_APPOINTMENTS_AND_RESULTS",
    "HELP_URL_SETUP_FIND_ORGANIZATION",
    "NEXT_PUBLIC_MEDIA_FAVICON",
    "NEXT_PUBLIC_MEDIA_LOGO",
    "OKTA_CLIENT_SECRET",
    "TERMS_OF_USE_URL"
  ))) |
  to_entries[] |
  "\(.key)=\(.value)"
'
