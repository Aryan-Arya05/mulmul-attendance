# Mulmul Attendance

Store attendance for Shop Mulmul: selfie + GPS punch in/out, leave requests and approvals, shifts with late marks and overtime, and a monthly payroll Excel.

- **App:** static files served by GitHub Pages at https://attendance.mulmul.co/. It holds no data.
- **Sign-in:** Mulmul Threads accounts (email + password, or Google). Store staff are added from Setup, People, Add person: they get an invite email, set a password and can use Attendance only (`att-invite` function, `db/003_attendance_only_people.sql`); Threads shows them nothing.
- **Data:** the `mulmul-workspace` (Mulmul Threads) Supabase project. Tables and functions are prefixed `att_`; selfies sit in the private `attendance` storage bucket. Every rule (who sees what, the store distance check, punch order, approvals) is enforced in the database, see `db/001_attendance.sql`.

Late marks are counted and flagged to HR/admins under Reports; they never change payable days on their own.
Punch photos are deleted 90 days after the punch by the `att-cleanup` edge function (`db/functions/att-cleanup/index.ts`), run nightly at 3 am IST by the database; the punch record stays.

Roles: Threads founders/admins and people marked **HR** manage everything. **Store managers** see their own store, approve its leave and correct missed punches. **Staff** see only their own records.

Never commit data files to this repo. It is public; data stays in the database behind sign-in.
