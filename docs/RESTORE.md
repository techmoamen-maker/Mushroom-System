# Restoring a Production Convex Backup

This document describes how to restore a production Convex backup from a GitHub Actions artifact. All steps can be run by an agent or operator without manual dashboard interaction.

## Prerequisites

1. **GitHub CLI (`gh`)** installed and authenticated (`gh auth login`)
2. **Convex CLI (`npx convex`)** installed
3. **Convex access token** set as `CONVEX_ACCESS_TOKEN` in your environment or GitHub secret

## Step 1: Download the backup artifact

List available backup artifacts:

```bash
gh api repos/techmoamen-maker/Mushroom-System/actions/artifacts \
  --jq '.artifacts[] | select(.name | startswith("convex-prod-backup")) | {name, size_in_bytes, created_at}'
```

Download a specific artifact (replace `ARTIFACT_ID` with the artifact ID from the list above):

```bash
gh api -X GET \
  repos/techmoamen-maker/Mushroom-System/actions/artifacts/ARTIFACT_ID/zip \
  > backup-artifact.zip
unzip backup-artifact.zip
```

This extracts a ZIP file like `backups/prod-20261117-114522.zip`.

## Step 2: Restore to a throwaway dev deployment

**Never restore directly to production.** Always restore to a dev deployment first to verify.

```bash
# Log in to Convex (interactive, requires browser)
npx convex login

# Or set the access token non-interactively
echo '{"accessToken": "'"$CONVEX_ACCESS_TOKEN"'"}' > ~/.convex/config.json

# Import the backup into a dev deployment
npx convex import --deployment dev --replace -y path/to/prod-YYYYMMDD-HHMMSS.zip
```

The `--replace` flag replaces all existing data in the dev deployment with the backup data. The `-y` flag skips the confirmation prompt.

## Step 3: Verify record counts

After import, verify that record counts match the production backup:

```bash
# List tables and counts in the dev deployment
npx convex data --deployment dev
```

Or check specific tables:

```bash
npx convex run --deployment dev internal:admin:tableCounts '{}'
```

Expected counts (from the last verified production export):
- `users`: 23
- `greenhouses`: 3
- `customers`: 26
- `inventory_items`: 12
- `employees`: 2
- `petty_cash`: 1
- `sensor_readings`: 1
- `varieties`: 1
- `cycles`: 1
- Total: ~1,321 documents

If counts differ significantly, investigate before proceeding.

## Step 4: (Optional) Restore to production

Only restore to production after verifying the dev deployment. This is a destructive operation — all existing production data will be replaced.

```bash
npx convex import --deployment prod --replace -y path/to/prod-YYYYMMDD-HHMMSS.zip
```

**Warning:** This deletes all current production data and replaces it with the backup. Only do this in an emergency recovery scenario.

## Retention

- Backup artifacts are retained for **30 days** in GitHub Actions.
- After 30 days, artifacts are automatically deleted by GitHub.
- The workflow keeps the last 30 backup ZIPs locally before uploading; older ones are rotated out.

## Security

- Backup ZIPs contain `pin_hash` values and other sensitive data.
- Artifacts are private (accessible only to repository collaborators).
- Never commit backup files to git (`backups/` is in `.gitignore`).
- Never print backup contents to logs or terminal output.
