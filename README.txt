ExamCompass dynamic mock-exam social preview update

Contents:
- index.js: updated backend entry file.

What changed:
- Updates only the GET /tutor/mock route and its Cloudinary preview-image helper.
- Uses the ExamSet schema fields: title, subject, duration, examCategory,
  institutionName, studyLevel, academicLevel and examType.
- Converts duration from seconds to minutes (the schema default is 3600 seconds).
- Uses ExamCompass branding in the server-rendered title, description, Open Graph
  and Twitter metadata.
- Looks up the exam whenever accessCode is supplied; courseCode is optional.
- Keeps accessCode out of canonical URLs and social metadata.
- Keeps the existing HTML template and exam-access flow unchanged.

Important:
The supplied ExamSet schema does not contain a question-count field or embedded
questions array. For that reason this version does not invent a question count.
A precise count would require inspecting the CBT and theory question model schemas
and their examSet relationship.

Deployment:
Replace the backend's existing index.js with the included file and deploy/restart
the backend. Ensure FRONTEND_ORIGIN is set to the public ExamCompass frontend
origin and that the existing Cloudinary background image remains available.
