EXAMCOMPASS — SCHOOL-LINKED DEPARTMENT & ADMIN PROVISIONING UPDATE

Files changed:
- models/Faculty.js: faculty records are institution-scoped; duplicate faculty names are allowed across institutions.
- models/Department.js: adds institution ownership while preserving existing records.
- models/User.js: adds the department_admin role.
- routes/auth.js: student faculty/department selection is validated against the selected institution; no more global name-only auto-creation.
- index.js: institution-filtered faculty/departments, school-linked department creation, department-specific administrator creation, email invitation, one-time password setup page and activation endpoint.

NEW DEPARTMENT API
POST /api/departments (requires existing admin/superadmin bearer token)
JSON body:
{
  "name": "Biochemistry",
  "institution": "<Institution ObjectId>",
  "faculty": "<Faculty ObjectId>",
  "adminName": "Department Administrator",
  "adminEmail": "admin@example.edu",
  "subtitle": "Department of Biochemistry",
  "courses": []
}

FACULTY API
GET /api/faculties?institution=<Institution ObjectId>
POST /api/users/institutions (admin/superadmin) with {"name":"Obafemi Awolowo University","abbreviation":"OAU"} to create a school.
PATCH /api/users/institutions/:id (admin/superadmin) with {"abbreviation":"OAU"} to set/correct an existing school code.
POST /api/faculties (admin/superadmin) with {"name":"Faculty of Science","institution":"<Institution ObjectId>"}
GET /api/departments?institution=<Institution ObjectId>&faculty=<Faculty ObjectId>

EMAIL CONFIGURATION
The backend uses the existing Resend email service. Ensure Render environment variables are set:
- RESEND_API_KEY
- RESEND_FROM_EMAIL (verified sender address)
- RESEND_FROM_NAME (optional)
- FRONTEND_ORIGIN (optional; defaults to https://www.examguard.com.ng)
The invitation link is hosted by the backend at https://examguide.onrender.com/department-admin-setup (or BACKEND_PUBLIC_URL) and expires after 48 hours.

SUBDOMAIN
New department slugs use department-short-name + institution abbreviation, e.g. biochemistry-oau. Ensure each Institution has its official abbreviation populated. If absent, the code falls back to initials derived from the institution name.

IMPORTANT DEPLOYMENT NOTES
1. Deploy the changed files, keeping all other backend files untouched.
2. On startup, index.js drops the old globally-unique Faculty name index (name_1), then creates the institution+name unique index. This is required because the old schema enforced faculty-name uniqueness across all schools.
3. Existing Faculty/Department documents are not deleted or recreated. Their institution fields remain null until linked to an Institution. New department creation requires an institution and an institution-owned faculty.
4. Existing legacy departments are not automatically assigned a school because the current data does not reliably establish their institution. Link those records using authoritative school data before relying on school-specific admin management.
5. Existing admin user role and ordinary login remain unchanged. New departmental admins have role=department_admin and are assigned to one institution, faculty and department.
6. The activation page sets the password using a one-time hashed token. The raw invitation token is never stored in MongoDB.

The central CBT engine and existing department content/exam relationships are not changed.
