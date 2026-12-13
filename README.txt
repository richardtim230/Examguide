EXAMCOMPASS — OAU ACADEMIC DATA MIGRATION

PACKAGE CONTENTS
- index.js: updated backend entry point with a one-time OAU migration.

WHAT THE MIGRATION DOES
1. Finds the existing Institution record for Obafemi Awolowo University (OAU), using its name and/or OAU abbreviation.
2. Assigns every existing Faculty record to that institution.
3. Merges duplicate faculty records with the same name (case-insensitive). Department and User faculty references are redirected to the retained faculty record before duplicate faculty documents are removed.
4. Assigns every existing Department to OAU and ensures each department has a valid faculty reference. Departments with missing/broken faculty references are assigned to an "Unassigned Faculty" record.
5. Synchronizes institution/faculty references for users already linked to those departments or faculties.
6. Replaces long department portal slugs with compact, readable, globally unique slugs ending in -oau. Examples include biochem-mol-bio-oau and comp-sci-oau. The actual department display names are not changed.
7. Records completion in MongoDB collection system_migrations under the key oau-academic-link-and-short-slugs-v1. Later server restarts skip the migration.

DEPLOYMENT
1. Back up your current backend index.js and, ideally, take a MongoDB backup/snapshot before deployment.
2. Replace the backend project's index.js with this package's index.js.
3. Commit and deploy to the existing Render backend service.
4. Check Render logs for: "OAU academic migration complete".
5. Check the institutions/faculties/departments in the central academic administration page and test a few department portal URLs.

IMPORTANT NOTES
- The OAU Institution record must already exist in the Institution collection. If it cannot be found, the migration logs an error and does not mark itself complete, so it can retry after the institution record is corrected.
- The migration runs automatically after MongoDB connects. No Render shell access or manual command is required.
- Existing department portal slugs will change to the new short slugs. Any old subdomain URLs/bookmarks may stop resolving unless you separately configure redirects/aliases for them. Update any external links that contain the old slugs.
- Faculty duplicates are merged only when their names match after case/spacing/diacritic normalization. References in Departments and Users are redirected before duplicate Faculty records are deleted. Other department data, exams, resources, announcements and department IDs are not recreated or deleted.
- This package changes only index.js; it does not include .env or any secrets.
- JavaScript syntax was checked locally. No live Render, MongoDB, or production migration test was performed.
