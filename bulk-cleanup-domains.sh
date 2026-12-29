#!/bin/bash

# Tool to run the domain cleanup script for a list of domains provided in a file.
# Each domain should be on a new line in the input file.
#
# Schools that moved to the new CourseLit still use the same files. Clean those up
# with --keep-files. See packages/scripts/src/cleanup-domain.ts.

FILE=$1
FILE_OPTION=$2

if [ -z "$FILE" ] || { [ "$FILE_OPTION" != "--keep-files" ] && [ "$FILE_OPTION" != "--delete-files" ]; }; then
  echo "Usage: $0 <path_to_domains_list_file> <--keep-files | --delete-files>"
  exit 1
fi

if [ ! -f "$FILE" ]; then
  echo "Error: File $FILE not found."
  exit 1
fi

FAILED=()

echo "Starting bulk cleanup..."

while IFS= read -r domain || [ -n "$domain" ]; do
  # Trim potential whitespace or carriage returns (common in files exported from Excel)
  domain=$(echo "$domain" | tr -d '\r' | xargs)
  
  if [ -z "$domain" ]; then
    continue
  fi

  echo "--------------------------------------------------"
  echo "Cleaning up domain: $domain"
  pnpm --filter @courselit/scripts domain:cleanup "$domain" "$FILE_OPTION" < /dev/null || FAILED+=("$domain")
done < "$FILE"

echo "--------------------------------------------------"
echo "Bulk cleanup process completed."

if [ ${#FAILED[@]} -gt 0 ]; then
  echo "Failed: ${FAILED[*]}"
  exit 1
fi
