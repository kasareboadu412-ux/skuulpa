import pg from "pg";

/** Remove everything the suite made: qa-bot-* schools and accounts, 02099… parents. */
export default async function clean() {
  const url = process.env.QA_DB_URL ?? "";
  if (!/@127\.0\.0\.1:/.test(url)) throw new Error("Refusing to clean a non-local database.");
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  const mine = "(select id from schools where name like 'qa-bot-%')";
  const classes = `(select id from classes where school_id in ${mine})`;
  for (const sql of [
    `delete from fee_payments where student_id in (select id from students where school_id in ${mine})`,
    `delete from absence_notifications where class_id in ${classes}`,
    `delete from attendance_records where class_id in ${classes}`,
    `delete from admission_applications where school_id in ${mine}`,
    `delete from students where school_id in ${mine}`,
    `delete from homework where class_id in ${classes}`,
    `delete from assessments where class_id in ${classes}`,
    `delete from schemes_of_work where class_id in ${classes}`,
    `delete from teacher_subject_assignments where class_id in ${classes}`,
    `delete from fee_structures where school_id in ${mine}`,
    `delete from classes where school_id in ${mine}`,
    `delete from invoices where school_id in ${mine}`,
    `delete from schools where id in ${mine}`,
    `delete from auth.users where email like 'qa-bot-%@example.invalid' or email like 'parent\\_02099%'`,
  ]) await db.query(sql);
  await db.end();
}
